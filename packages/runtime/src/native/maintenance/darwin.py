"""Private Darwin maintenance helper. No shell, recursive mutation or path fallback."""
import contextlib
import ctypes
import errno
import fcntl
import hashlib
import json
import os
import re
import stat
import sys
import time
import uuid

DAY = 86400000
MAX_FILE = 64 * 1024 * 1024
MAX_ACTIONS = 20
MAX_MANIFEST = 32768
DEADLINE = time.monotonic() + 16
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
READ = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
LOCK = ".remcp-maintenance-lock"
QUARANTINE = ".remcp-quarantine"
lib = ctypes.CDLL(None, use_errno=True)
lib.renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
lib.renameatx_np.restype = ctypes.c_int
lib.acl_get_fd_np.argtypes = [ctypes.c_int, ctypes.c_int]
lib.acl_get_fd_np.restype = ctypes.c_void_p
lib.acl_free.argtypes = [ctypes.c_void_p]
lib.acl_free.restype = ctypes.c_int
RENAME_EXCL = 0x4
ACL_TYPE_EXTENDED = 0x100

def fail():
    raise ValueError("maintenance_darwin_refused")

def tick(expires=None):
    if time.monotonic() >= DEADLINE or expires is not None and time.time_ns() // 1000000 >= expires:
        fail()

def exact(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys.split()):
        fail()

def valid_uuid(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", value))

def safe_name(name):
    return (isinstance(name, str) and bool(re.fullmatch(r"[\w][\w. -]{0,119}\.(?:tmp|temp)", name, re.I))
            and not re.search(r"password|credential|secret|token|id_rsa|\.env|\.\.", name, re.I))

def no_acl(fd):
    ctypes.set_errno(0)
    acl = lib.acl_get_fd_np(fd, ACL_TYPE_EXTENDED)
    if acl:
        lib.acl_free(acl)
        fail()
    if ctypes.get_errno() != errno.ENOENT:
        fail()

def private_dir(fd, device=None):
    info = os.fstat(fd)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        fail()
    if device is not None and info.st_dev != device:
        fail()
    no_acl(fd)
    return info

@contextlib.contextmanager
def directory(parent, name, device=None, create=False):
    if create:
        os.mkdir(name, 0o700, dir_fd=parent)
    fd = os.open(name, DIR, dir_fd=parent)
    try:
        private_dir(fd, device)
        yield fd
    finally:
        os.close(fd)

@contextlib.contextmanager
def root_directory(root):
    if (not isinstance(root, str) or not root.startswith("/") or len(root) > 300
            or root != os.path.normpath(root) or root in ("/", "/Users", "/private", "/private/var", "/Volumes")
            or re.match(r"^/(?:System|Library|Applications|bin|sbin|usr|dev|etc)(?:/|$)", root)
            or any(ord(c) < 32 for c in root)):
        fail()
    fd = os.open("/", DIR)
    try:
        for part in root[1:].split("/"):
            nxt = os.open(part, DIR, dir_fd=fd)
            os.close(fd)
            fd = nxt
        yield fd, private_dir(fd)
    finally:
        os.close(fd)

@contextlib.contextmanager
def root_lock(fd, root_info):
    with directory(fd, LOCK, root_info.st_dev, create=True) as marker:
        held = os.fstat(marker)
        try:
            yield
        finally:
            current = os.stat(LOCK, dir_fd=fd, follow_symlinks=False)
            if (current.st_dev, current.st_ino) != (held.st_dev, held.st_ino):
                fail()
            os.rmdir(LOCK, dir_fd=fd)
            os.fsync(fd)

def digest(values):
    return hashlib.sha256(":".join(map(str, values)).encode()).hexdigest()

def stable(info, root_info):
    return [root_info.st_dev, root_info.st_ino, info.st_dev, info.st_ino,
            info.st_uid, info.st_mode, info.st_nlink, info.st_size, info.st_mtime_ns]

def metadata(info, root_info):
    return stable(info, root_info) + [info.st_ctime_ns]

def eligible(info, root_info):
    return (stat.S_ISREG(info.st_mode) and info.st_dev == root_info.st_dev
            and info.st_uid == os.getuid() and info.st_nlink == 1
            and not info.st_mode & 0o022 and 0 <= info.st_size <= MAX_FILE
            and time.time_ns() - info.st_mtime_ns >= 7 * DAY * 1000000)

def snapshot(fd, parent, name, root_info):
    tick()
    no_acl(fd)
    before = os.fstat(fd)
    if not eligible(before, root_info):
        fail()
    os.lseek(fd, 0, os.SEEK_SET)
    hashed = hashlib.sha256()
    remaining = before.st_size
    while remaining:
        tick()
        chunk = os.read(fd, min(131072, remaining))
        if not chunk:
            fail()
        hashed.update(chunk)
        remaining -= len(chunk)
    after = os.fstat(fd)
    linked = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if metadata(before, root_info) != metadata(after, root_info) or metadata(before, root_info) != metadata(linked, root_info):
        fail()
    content = hashed.hexdigest()
    return (digest(metadata(before, root_info) + [content]), digest(stable(before, root_info) + [content]), before)

@contextlib.contextmanager
def candidate(parent, name, root_info, lock=False):
    if not safe_name(name):
        fail()
    fd = os.open(name, READ, dir_fd=parent)
    try:
        if lock:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        snap, identity, info = snapshot(fd, parent, name, root_info)
        yield fd, snap, identity, info
    finally:
        os.close(fd)

def action(name, snap, info, identifier=None):
    return {"id": identifier or str(uuid.uuid4()), "path": name,
            "bytes": info.st_size, "ageDays": (time.time_ns() - info.st_mtime_ns) // (DAY * 1000000),
            "snapshot": snap}

def scan(root, info):
    actions = []
    truncated = False
    with os.scandir(root) as entries:
        for i, entry in enumerate(entries):
            tick()
            if i >= 2000 or len(actions) >= MAX_ACTIONS:
                truncated = True
                break
            if not safe_name(entry.name) or not entry.is_file(follow_symlinks=False):
                continue
            try:
                with candidate(root, entry.name, info) as (_, snap, _, st):
                    actions.append(action(entry.name, snap, st))
            except (OSError, ValueError):
                tick()
    return {"actions": actions, "truncated": truncated}

def valid_actions(actions):
    if not isinstance(actions, list) or not 1 <= len(actions) <= MAX_ACTIONS:
        fail()
    ids, names = set(), set()
    for a in actions:
        exact(a, "id path bytes ageDays snapshot")
        if (not valid_uuid(a["id"]) or not safe_name(a["path"]) or a["id"] in ids or a["path"] in names
                or type(a["bytes"]) is not int or not 0 <= a["bytes"] <= MAX_FILE
                or type(a["ageDays"]) is not int or a["ageDays"] < 7
                or not isinstance(a["snapshot"], str) or not re.fullmatch(r"[a-f0-9]{64}", a["snapshot"])):
            fail()
        ids.add(a["id"])
        names.add(a["path"])

def rename_exclusive(source, name, target):
    raw = os.fsencode(name)
    if lib.renameatx_np(source, raw, target, raw, RENAME_EXCL):
        raise OSError(ctypes.get_errno(), "native no-replace rename refused")

def move_verified(source, target, name, root_info, approved, recorded=None, expires=None):
    with candidate(source, name, root_info, lock=True) as (fd, snap, identity, info):
        if snap != approved["snapshot"] or info.st_size != approved["bytes"] or (recorded and identity != recorded):
            fail()
        tick(expires)
        rename_exclusive(source, name, target)
        _, after, _ = snapshot(fd, target, name, root_info)
        if after != identity:
            fail()
        os.fsync(target)
        os.fsync(source)
        return identity

@contextlib.contextmanager
def quarantine(root, info, create=False):
    if create:
        try:
            os.mkdir(QUARANTINE, 0o700, dir_fd=root)
        except FileExistsError:
            pass
    with directory(root, QUARANTINE, info.st_dev) as q:
        yield q

def write_manifest(batch, plan, items):
    fd = os.open("manifest.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                 0o600, dir_fd=batch)
    with os.fdopen(fd, "wb") as stream:
        raw = json.dumps({"version": 4, "planId": plan, "createdAt": time.time_ns() // 1000000,
                          "actions": items}, separators=(",", ":"), ensure_ascii=False).encode()
        if len(raw) > MAX_MANIFEST:
            fail()
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    os.fsync(batch)

def read_manifest(batch, plan):
    fd = os.open("manifest.json", READ, dir_fd=batch)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        no_acl(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1 or not 0 < info.st_size <= MAX_MANIFEST:
            fail()
        raw = stream.read(MAX_MANIFEST + 1)
        if len(raw) != info.st_size:
            fail()
    m = json.loads(raw)
    exact(m, "version planId createdAt actions")
    if m["version"] != 4 or m["planId"] != plan or type(m["createdAt"]) is not int:
        fail()
    actions = m["actions"]
    for a in actions:
        exact(a, "id path bytes ageDays snapshot identity")
        if not isinstance(a["identity"], str) or not re.fullmatch(r"[a-f0-9]{64}", a["identity"]):
            fail()
    valid_actions([{k: v for k, v in a.items() if k != "identity"} for a in actions])
    return m

def quarantine_apply(root, info, plan, actions, expires):
    valid_actions(actions)
    recorded = []
    for a in actions:
        with candidate(root, a["path"], info) as (_, snap, identity, st):
            if snap != a["snapshot"] or st.st_size != a["bytes"]:
                fail()
            recorded.append(dict(a, identity=identity))
    with quarantine(root, info, create=True) as q:
        with directory(q, plan, info.st_dev, create=True) as batch:
            write_manifest(batch, plan, recorded)
            os.fsync(q)
            os.fsync(root)
            for a in recorded:
                tick(expires)
                move_verified(root, batch, a["path"], info, a, a["identity"], expires)
    return {"planId": plan, "status": "quarantined", "actions": [{"id": a["id"], "status": "quarantined"} for a in actions]}

def batch_inventory(batch, info, manifest):
    actions, unverified = [], 0
    for a in manifest["actions"]:
        tick()
        try:
            with candidate(batch, a["path"], info) as (_, snap, identity, st):
                if identity != a["identity"]:
                    fail()
                actions.append(action(a["path"], snap, st, a["id"]))
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            tick()
            unverified += 1
    # Interrupted purge staging is never reported as a successful deletion.
    with os.scandir(batch) as entries:
        for i, entry in enumerate(entries):
            if i >= 100:
                unverified += 1
                break
            if entry.name.startswith(".purge-"):
                unverified += 1
    return actions, unverified

def list_batches(root, info, purge):
    batches, truncated, unverified = [], False, 0
    try:
        os.stat(QUARANTINE, dir_fd=root, follow_symlinks=False)
    except FileNotFoundError:
        return {"batches": [], "truncated": False, "unverified": 0, "purgeEnabled": purge}
    with quarantine(root, info) as q:
        with os.scandir(q) as entries:
            for i, entry in enumerate(entries):
                tick()
                if i >= 200 or len(batches) >= MAX_ACTIONS:
                    truncated = True
                    break
                if not valid_uuid(entry.name) or not entry.is_dir(follow_symlinks=False):
                    continue
                try:
                    with directory(q, entry.name, info.st_dev) as batch:
                        m = read_manifest(batch, entry.name)
                        a, n = batch_inventory(batch, info, m)
                        unverified += n
                        if a:
                            batches.append({"quarantineId": entry.name, "createdAt": m["createdAt"],
                                            "count": len(a), "bytes": sum(x["bytes"] for x in a)})
                except (OSError, ValueError):
                    tick()
                    unverified += 1
    return {"batches": sorted(batches, key=lambda x: -x["createdAt"]), "truncated": truncated,
            "unverified": unverified, "purgeEnabled": purge}

def recovery_apply(root, info, batch, manifest, plan, actions, operation, expires):
    valid_actions(actions)
    known = {a["id"]: a for a in manifest["actions"]}
    for a in actions:
        record = known.get(a["id"])
        if not record or record["path"] != a["path"]:
            fail()
        with candidate(batch, a["path"], info) as (_, snap, identity, st):
            if snap != a["snapshot"] or identity != record["identity"] or st.st_size != a["bytes"]:
                fail()
        if operation == "restore":
            try:
                os.stat(a["path"], dir_fd=root, follow_symlinks=False)
                fail()
            except FileNotFoundError:
                pass
    status = "restored" if operation == "restore" else "purged"
    for a in actions:
        tick(expires)
        name, identity = a["path"], known[a["id"]]["identity"]
        if operation == "restore":
            move_verified(batch, root, name, info, a, identity, expires)
        else:
            # First move to an exclusive private tombstone, verify the inode
            # and bytes, then unlink only that entry. Never recurse or retry.
            stage = ".purge-" + plan + "-" + a["id"]
            with directory(batch, stage, info.st_dev, create=True) as dest:
                move_verified(batch, dest, name, info, a, identity, expires)
                with candidate(dest, name, info, lock=True) as (fd, _, current, _):
                    if current != identity:
                        fail()
                    tick(expires)
                    os.unlink(name, dir_fd=dest)
                    if os.fstat(fd).st_nlink != 0:
                        fail()
                os.fsync(dest)
            os.rmdir(stage, dir_fd=batch)
            os.fsync(batch)
    return {"planId": plan, "status": status, "actions": [{"id": a["id"], "status": status} for a in actions]}

def expiry(value):
    if type(value) is not int or value <= time.time_ns() // 1000000 or value > time.time_ns() // 1000000 + 300000:
        fail()

def main(req):
    exact(req, "root op purgeEnabled args")
    if type(req["purgeEnabled"]) is not bool or not isinstance(req["args"], dict):
        fail()
    op, a = req["op"], req["args"]
    with root_directory(req["root"]) as (root, info):
        if op == "scan":
            exact(a, "")
            return scan(root, info)
        if op == "list":
            exact(a, "")
            return list_batches(root, info, req["purgeEnabled"])
        if op == "apply":
            exact(a, "planId actions expiresAt")
            expiry(a["expiresAt"])
            if not valid_uuid(a["planId"]):
                fail()
            with root_lock(root, info):
                return quarantine_apply(root, info, a["planId"], a["actions"], a["expiresAt"])
        if op not in ("prepareRecovery", "applyRecovery") or a.get("operation") not in ("restore", "purge") or (a["operation"] == "purge" and not req["purgeEnabled"]) or not valid_uuid(a.get("quarantineId")):
            fail()
        if op == "prepareRecovery":
            exact(a, "quarantineId operation")
            with quarantine(root, info) as q, directory(q, a["quarantineId"], info.st_dev) as batch:
                actions, unverified = batch_inventory(batch, info, read_manifest(batch, a["quarantineId"]))
                return {"actions": actions, "truncated": unverified > 0}
        exact(a, "quarantineId operation planId actions expiresAt")
        expiry(a["expiresAt"])
        if not valid_uuid(a["planId"]):
            fail()
        with root_lock(root, info), quarantine(root, info) as q, directory(q, a["quarantineId"], info.st_dev) as batch:
            return recovery_apply(root, info, batch, read_manifest(batch, a["quarantineId"]), a["planId"], a["actions"], a["operation"], a["expiresAt"])

if __name__ == "__main__":
    try:
        if sys.platform != "darwin" or os.getuid() == 0 or os.getuid() != os.geteuid():
            fail()
        if sys.argv[1:] == ["--probe"]:
            print('{"ready":true}')
        else:
            if len(sys.argv) != 1:
                fail()
            raw = sys.stdin.buffer.read(65537)
            if len(raw) > 65536:
                fail()
            print(json.dumps(main(json.loads(raw)), separators=(",", ":"), ensure_ascii=True))
    except Exception:
        # Never leak paths, raw OS errors, input, or contents to model or logs.
        print('{"error":"maintenance_darwin_refused"}')
        sys.exit(1)
