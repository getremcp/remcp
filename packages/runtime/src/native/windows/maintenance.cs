// Source-only private Windows maintenance adapter. NTFS, single-name,
// directory-relative opens; all mutation is by exclusive file HANDLE.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public static class RM_Maintenance {
 const uint ReadControl=0x20000, Sync=0x100000, DeleteAccess=0x10000;
 const uint ReadFileAccess=ReadControl|Sync|0x81, DirAccess=ReadControl|Sync|0xA1, DirWrite=DirAccess|6;
 const uint Normal=0x80, DirectoryAttr=0x10, Reparse=0x400, ShareDir=3;
 const uint FileOpen=1, FileCreate=2, FileOpenIf=3;
 const long MaxFile=64L*1024*1024, Day=86400000;
 const string Q=".remcp-quarantine", Lock=".remcp-maintenance-lock";
 static readonly Regex Name=new Regex(@"^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,119}\.(?:tmp|temp)$",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
 static readonly Regex Sensitive=new Regex(@"password|credential|secret|token|id_rsa|\.env|\.\.",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
 static readonly Regex Reserved=new Regex(@"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
 static readonly Regex Uuid=new Regex(@"^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$");
 static readonly Regex Hash=new Regex(@"^[a-f0-9]{64}$");
 static readonly Regex Component=new Regex(@"^[a-zA-Z0-9_][a-zA-Z0-9_. -]{0,119}$");
 static readonly Regex Blocked=new Regex(@"^(?:Windows|Program Files(?: \(x86\))?|ProgramData|System Volume Information|Recovery|PerfLogs|\$Recycle\.Bin)$",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
 static readonly SecurityIdentifier SystemSid=new SecurityIdentifier("S-1-5-18"), AdminSid=new SecurityIdentifier("S-1-5-32-544");
 [StructLayout(LayoutKind.Sequential)] struct UnicodeString { public ushort Length,MaximumLength; public IntPtr Buffer; }
 [StructLayout(LayoutKind.Sequential)] struct ObjectAttributes { public uint Length; public IntPtr RootDirectory,ObjectName; public uint Attributes; public IntPtr SecurityDescriptor,SecurityQualityOfService; }
 [StructLayout(LayoutKind.Sequential)] struct IoStatus { public IntPtr Status,Information; }
 [StructLayout(LayoutKind.Sequential)] struct FileInfo { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write; public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow; }
 [StructLayout(LayoutKind.Sequential)] struct BasicInfo { public long Creation,Access,Write,Change; public uint Attributes; }
 [DllImport("ntdll.dll")] static extern int NtCreateFile(out IntPtr handle,uint access,ref ObjectAttributes attrs,out IoStatus ios,IntPtr size,uint fileAttrs,uint share,uint disposition,uint options,IntPtr ea,uint eaLength);
 [DllImport("ntdll.dll")] static extern uint RtlNtStatusToDosError(int status);
 [DllImport("ntdll.dll")] static extern int NtSetInformationFile(SafeFileHandle h,out IoStatus ios,IntPtr buffer,uint length,int informationClass);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string path);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder name,uint size,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetVolumeInformationByHandleW(SafeFileHandle h,StringBuilder name,uint size,out uint serial,out uint maxComponent,out uint flags,StringBuilder fs,uint fsSize);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out FileInfo info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,out BasicInfo info,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,IntPtr buffer,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,IntPtr buffer,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(SafeFileHandle h,byte[] buffer,uint size,out uint read,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(SafeFileHandle h,byte[] buffer,uint size,out uint written,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFilePointerEx(SafeFileHandle h,long distance,out long pos,uint method);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool FlushFileBuffers(SafeFileHandle h);
 [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle h,uint objectType,uint securityInfo,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);

 static Exception Refused() { return new InvalidOperationException("maintenance_windows_refused"); }
 static void Require(bool good) { if(!good)throw Refused(); }
 static void Win(bool good) { if(!good)throw new Win32Exception(Marshal.GetLastWin32Error()); }
 static long Now() { return (DateTime.UtcNow.Ticks-621355968000000000L)/10000; }
 static long Number(object v) { Require(v is int || v is long); return Convert.ToInt64(v,CultureInfo.InvariantCulture); }
 static string Str(object v) { var s=v as string; Require(s!=null); return s; }
 static IDictionary<string,object> Dict(object v) { var d=v as IDictionary<string,object>; Require(d!=null);return d; }
 static void Exact(IDictionary<string,object> d,string keys) { var a=keys.Length==0?new string[0]:keys.Split(' ');Require(d.Count==a.Length);foreach(string k in a)Require(d.ContainsKey(k)); }
 static Dictionary<string,object> Obj(params object[] entries) { var d=new Dictionary<string,object>();for(int i=0;i<entries.Length;i+=2)d.Add((string)entries[i],entries[i+1]);return d; }
 static string Hex(byte[] bytes) { return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant(); }
 static string Digest(string value) { using(var h=SHA256.Create())return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(value))); }
 static bool SafeName(string name) { return name!=null&&Name.IsMatch(name)&&!Sensitive.IsMatch(name)&&!Reserved.IsMatch(name); }
 static void Single(string name) { Require(name!=null&&name.Length>0&&name.Length<=160&&name!="."&&name!=".."&&name.IndexOfAny(new[]{'\\','/',':','\0'})<0&&!name.EndsWith(".")&&!name.EndsWith(" ")&&!Reserved.IsMatch(name)); }
 static bool Absent(Win32Exception e) { return e.NativeErrorCode==2||e.NativeErrorCode==3; }
 static SafeFileHandle Relative(SafeFileHandle parent,string name,bool dir,uint access,uint share,uint disposition) {
  Single(name);IntPtr text=IntPtr.Zero,ustr=IntPtr.Zero;bool retained=false;
  try {
   parent.DangerousAddRef(ref retained);text=Marshal.StringToHGlobalUni(name);
   var u=new UnicodeString{Length=checked((ushort)(name.Length*2)),MaximumLength=checked((ushort)((name.Length+1)*2)),Buffer=text};
   ustr=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));Marshal.StructureToPtr(u,ustr,false);
   var a=new ObjectAttributes{Length=(uint)Marshal.SizeOf(typeof(ObjectAttributes)),RootDirectory=parent.DangerousGetHandle(),ObjectName=ustr,Attributes=0x1040};
   IoStatus ios;IntPtr raw;
   int result=NtCreateFile(out raw,access,ref a,out ios,IntPtr.Zero,dir?DirectoryAttr:Normal,share,disposition,0x200000|0x20|(dir?1u:0x40u),IntPtr.Zero,0);
   if(result<0)throw new Win32Exception((int)RtlNtStatusToDosError(result));Require(result==0);
   var h=new SafeFileHandle(raw,true);if(h.IsInvalid){h.Dispose();throw Refused();}
   try {var i=Info(h);Require(((i.Attributes&DirectoryAttr)!=0)==dir&&(i.Attributes&Reparse)==0);return h;}
   catch {h.Dispose();throw;}
  }finally{if(ustr!=IntPtr.Zero)Marshal.FreeHGlobal(ustr);if(text!=IntPtr.Zero)Marshal.FreeHGlobal(text);if(retained)parent.DangerousRelease();}
 }
 static string FinalName(SafeFileHandle h){var b=new StringBuilder(1024);uint n=GetFinalPathNameByHandleW(h,b,(uint)b.Capacity,0);Require(n>0&&n<b.Capacity);return b.ToString();}
 static FileInfo Info(SafeFileHandle h){FileInfo i;Win(GetFileInformationByHandle(h,out i));return i;}
 static BasicInfo Basic(SafeFileHandle h){BasicInfo b;Win(GetFileInformationByHandleEx(h,0,out b,(uint)Marshal.SizeOf(typeof(BasicInfo))));return b;}
 static long Size(FileInfo i){return (long)(((ulong)i.SizeHigh<<32)|i.SizeLow);}
 static string Id(FileInfo i){return i.Volume.ToString(CultureInfo.InvariantCulture)+":"+i.IndexHigh.ToString(CultureInfo.InvariantCulture)+":"+i.IndexLow.ToString(CultureInfo.InvariantCulture);}
 static string Private(SafeFileHandle h,SecurityIdentifier owner){
  IntPtr o,g,a,s,sd;uint result=GetSecurityInfo(h,1,5,out o,out g,out a,out s,out sd);
  if(result!=0)throw new Win32Exception((int)result);
  try{
   Require(sd!=IntPtr.Zero);uint length=GetSecurityDescriptorLength(sd);Require(length>0&&length<=65536);
   var raw=new byte[length];Marshal.Copy(sd,raw,0,(int)length);
   var desc=new RawSecurityDescriptor(raw,0);
   Require(desc.Owner!=null&&desc.Owner.Equals(owner)&&(desc.ControlFlags&ControlFlags.DiscretionaryAclPresent)!=0&&desc.DiscretionaryAcl!=null);
   foreach(GenericAce entry in desc.DiscretionaryAcl){
    var ace=entry as CommonAce;Require(ace!=null&&!ace.IsCallback);
    Require(ace.AceQualifier==AceQualifier.AccessAllowed||ace.AceQualifier==AceQualifier.AccessDenied);
    if(ace.AceQualifier==AceQualifier.AccessAllowed)Require(ace.SecurityIdentifier.Equals(owner)||ace.SecurityIdentifier.Equals(SystemSid)||ace.SecurityIdentifier.Equals(AdminSid));
   }
   using(var hash=SHA256.Create())return Hex(hash.ComputeHash(raw));
  }finally{if(sd!=IntPtr.Zero)LocalFree(sd);}
 }
 static void SingleStream(SafeFileHandle h,long size){
  IntPtr p=Marshal.AllocHGlobal(65536);
  try{Win(GetFileInformationByHandleEx(h,7,p,65536));int length=Marshal.ReadInt32(p,4);Require(Marshal.ReadInt32(p)==0&&length==14&&Marshal.ReadInt64(p,8)==size&&Marshal.PtrToStringUni(IntPtr.Add(p,24),length/2)=="::$DATA");}
  finally{Marshal.FreeHGlobal(p);}
 }
 sealed class Engine : IDisposable {
  readonly SecurityIdentifier owner;readonly Stopwatch watch=Stopwatch.StartNew();
  readonly List<SafeFileHandle> dirs=new List<SafeFileHandle>();
  SafeFileHandle root;FileInfo rootInfo;long expires=long.MaxValue;bool purgeEnabled;
  void Tick(){Require(watch.ElapsedMilliseconds<15000&&Now()<expires);}
  public Engine(string path,bool purge){
   using(var identity=WindowsIdentity.GetCurrent()){
    owner=identity.User;Require(owner!=null&&!owner.Equals(SystemSid)&&!(new WindowsPrincipal(identity)).IsInRole(WindowsBuiltInRole.Administrator));
   }
   purgeEnabled=purge;
   Require(path.Length<=300&&Regex.IsMatch(path,@"^[A-Za-z]:\\")&&path==Path.GetFullPath(path)&&!path.EndsWith("\\"));
   string[] parts=path.Substring(3).Split('\\');Require(parts.Length>=2&&!Blocked.IsMatch(parts[0])&&!(parts[0].Equals("Users",StringComparison.OrdinalIgnoreCase)&&parts.Length<=2));
   foreach(string part in parts){Single(part);Require(Component.IsMatch(part)&&!Sensitive.IsMatch(part));}
   try{
    string drive=path.Substring(0,3);Require(GetDriveTypeW(drive)==3);
    var h=CreateFileW(drive,DirAccess,ShareDir,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
    if(h.IsInvalid){h.Dispose();throw new Win32Exception(Marshal.GetLastWin32Error());}dirs.Add(h);
    var actual=new StringBuilder(512);uint n=GetFinalPathNameByHandleW(h,actual,(uint)actual.Capacity,0);
    Require(n>0&&n<actual.Capacity&&String.Equals(actual.ToString(),@"\\?\"+drive,StringComparison.OrdinalIgnoreCase));
    var fs=new StringBuilder(32);uint serial,max,flags;Win(GetVolumeInformationByHandleW(h,null,0,out serial,out max,out flags,fs,(uint)fs.Capacity));Require(fs.ToString()=="NTFS");
    uint volume=Info(h).Volume;
    for(int i=0;i<parts.Length;i++){Tick();h=Relative(h,parts[i],true,i==parts.Length-1?DirWrite:DirAccess,ShareDir,FileOpen);dirs.Add(h);Require(Info(h).Volume==volume);}
    root=h;rootInfo=Info(root);Private(root,owner);
   }catch{Dispose();throw;}
  }
  public void Dispose(){for(int i=dirs.Count-1;i>=0;i--)dirs[i].Dispose();dirs.Clear();}
  SafeFileHandle OpenDir(SafeFileHandle parent,string name,uint mode){
   var h=Relative(parent,name,true,DirWrite,ShareDir,mode);
   try{Require(Info(h).Volume==rootInfo.Volume);Private(h,owner);return h;}catch{h.Dispose();throw;}
  }
  SafeFileHandle OpenRegular(SafeFileHandle parent,string name,bool mutation){
   Require(SafeName(name));var h=Relative(parent,name,false,ReadFileAccess|(mutation?DeleteAccess:0),mutation?0u:1u,FileOpen);
   try{Require(String.Equals(FinalName(h),FinalName(parent)+"\\"+name,StringComparison.OrdinalIgnoreCase)&&String.Equals(Path.GetFileName(FinalName(h)),name,StringComparison.Ordinal));return h;}
   catch{h.Dispose();throw;}
  }
  sealed class Snapshot { public string Id,Stable,Fresh;public long Bytes,Age; }
  Snapshot Measure(SafeFileHandle h) {
   Tick();var i=Info(h);var b=Basic(h);
   long bytes=Size(i),age=(DateTime.UtcNow.ToFileTimeUtc()-b.Write)/(Day*10000);
   // Refuse special attributes, sparse/compressed/encrypted/offline files,
   // reparse points, multiple names and alternate streams.
   Require(i.Volume==rootInfo.Volume&&i.Links==1&&bytes>=0&&bytes<=MaxFile&&age>=7&&(i.Attributes&~(Normal|0x20u))==0);
   string security=Private(h,owner);SingleStream(h,bytes);
   long pos;Win(SetFilePointerEx(h,0,out pos,0));Require(pos==0);
   string content;using(var hash=SHA256.Create()){
    var buffer=new byte[131072];long left=bytes;
    while(left>0){Tick();uint got;Win(ReadFile(h,buffer,(uint)Math.Min(left,buffer.Length),out got,IntPtr.Zero));Require(got>0&&got<=left);hash.TransformBlock(buffer,0,(int)got,buffer,0);left-=got;}
    hash.TransformFinalBlock(new byte[0],0,0);content=Hex(hash.Hash);
   }
   var after=Info(h);var ab=Basic(h);SingleStream(h,bytes);
   Require(Id(after)==Id(i)&&after.Links==1&&Size(after)==bytes&&after.Attributes==i.Attributes&&ab.Creation==b.Creation&&ab.Write==b.Write&&ab.Change==b.Change&&Private(h,owner)==security);
   string stable=Digest(Id(rootInfo)+":"+Id(i)+":"+b.Creation+":"+b.Write+":"+bytes+":"+i.Attributes+":"+security+":"+content);
   return new Snapshot{Id=Id(i),Stable=stable,Fresh=Digest(stable+":"+b.Change),Bytes=bytes,Age=age};
  }
  static Dictionary<string,object> Action(string name,Snapshot s,string id){return Obj("id",id??Guid.NewGuid().ToString(),"path",name,"bytes",s.Bytes,"ageDays",s.Age,"snapshot",s.Fresh);}
  List<IDictionary<string,object>> Actions(object value,bool recorded){
   var a=value as object[];Require(a!=null&&a.Length>0&&a.Length<=20);
   var result=new List<IDictionary<string,object>>();var ids=new HashSet<string>();var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
   foreach(object item in a){var d=Dict(item);Exact(d,recorded?"id path bytes ageDays snapshot identity":"id path bytes ageDays snapshot");string id=Str(d["id"]),name=Str(d["path"]);
    Require(Uuid.IsMatch(id)&&SafeName(name)&&ids.Add(id)&&names.Add(name)&&Number(d["bytes"])>=0&&Number(d["bytes"])<=MaxFile&&Number(d["ageDays"])>=7&&Hash.IsMatch(Str(d["snapshot"])));
    if(recorded)Require(Hash.IsMatch(Str(d["identity"])));result.Add(d);}
   return result;
  }
  IEnumerable<string> Names(SafeFileHandle h,int limit){
   IntPtr p=Marshal.AllocHGlobal(65536);int total=0;bool restart=true;
   try{while(total<limit){
    Tick();if(!GetFileInformationByHandleEx(h,restart?15:14,p,65536)){int e=Marshal.GetLastWin32Error();if(e==18)yield break;throw new Win32Exception(e);}restart=false;
    int offset=0;for(;;){Require(offset>=0&&offset<=65536-68);int next=Marshal.ReadInt32(p,offset),len=Marshal.ReadInt32(p,offset+60);Require(len>0&&len%2==0&&len<=65536-offset-68);
     string name=Marshal.PtrToStringUni(IntPtr.Add(p,offset+68),len/2);if(name!="."&&name!=".."){yield return name;if(++total>=limit)yield break;}
     if(next==0)break;Require(next>=68+len&&next<=65536-offset);offset+=next;}
   }}finally{Marshal.FreeHGlobal(p);}
  }
  object Scan(){
   var actions=new List<object>();bool truncated=false;int count=0;
   foreach(string name in Names(root,2001)){if(++count>2000||actions.Count>=20){truncated=true;break;}if(!SafeName(name))continue;
    try{using(var h=OpenRegular(root,name,false)){actions.Add(Action(name,Measure(h),null));}}catch(Win32Exception){}catch(InvalidOperationException){Tick();}}
   return Obj("actions",actions,"truncated",truncated);
  }
  static void MarkDelete(SafeFileHandle h){IntPtr p=Marshal.AllocHGlobal(1);try{Marshal.WriteByte(p,1);Win(SetFileInformationByHandle(h,4,p,1));}finally{Marshal.FreeHGlobal(p);}}
  static void Move(SafeFileHandle source,SafeFileHandle target,string name){
   Require(SafeName(name));byte[] utf=Encoding.Unicode.GetBytes(name);int start=IntPtr.Size==8?20:12;int len=start+utf.Length+8;IntPtr p=Marshal.AllocHGlobal(len);bool held=false;
   try{for(int i=0;i<len;i++)Marshal.WriteByte(p,i,0);target.DangerousAddRef(ref held);Marshal.WriteIntPtr(p,IntPtr.Size,target.DangerousGetHandle());Marshal.WriteInt32(p,IntPtr.Size*2,utf.Length);Marshal.Copy(utf,0,IntPtr.Add(p,start),utf.Length);IoStatus ios;int status=NtSetInformationFile(source,out ios,p,(uint)len,10);if(status<0)throw new Win32Exception((int)RtlNtStatusToDosError(status));Require(status==0);Require(String.Equals(FinalName(source),FinalName(target)+"\\"+name,StringComparison.OrdinalIgnoreCase)&&String.Equals(Path.GetFileName(FinalName(source)),name,StringComparison.Ordinal));}
   finally{if(held)target.DangerousRelease();Marshal.FreeHGlobal(p);}
  }
  void Check(Snapshot s,IDictionary<string,object> a,string identity=null){Require(s.Fresh==Str(a["snapshot"])&&s.Bytes==Number(a["bytes"])&&(identity==null||s.Stable==identity));}
  void Missing(SafeFileHandle dir,string name){
   try{using(var h=Relative(dir,name,false,ReadFileAccess,1,FileOpen))throw Refused();}catch(Win32Exception e){if(!Absent(e))throw;}
  }
  void LockRun(Action work){
   using(var marker=Relative(root,Lock,false,ReadFileAccess|DeleteAccess,0,FileCreate)){
    Private(marker,owner);Require(Info(marker).Links==1);
    try{work();}finally{MarkDelete(marker);}
   }
  }
  static byte[] ReadAll(SafeFileHandle h,int max){
   long length=Size(Info(h));Require(length>0&&length<=max);var data=new byte[(int)length];uint read;Win(ReadFile(h,data,(uint)data.Length,out read,IntPtr.Zero));Require(read==data.Length);return data;
  }
  readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=20};
  void WriteManifest(SafeFileHandle batch,string plan,List<IDictionary<string,object>> entries){
   byte[] raw=Encoding.UTF8.GetBytes(json.Serialize(Obj("version",5,"planId",plan,"createdAt",Now(),"actions",entries)));Require(raw.Length<=32768);
   using(var h=Relative(batch,"manifest.json",false,ReadFileAccess|2,0,FileCreate)){
    Private(h,owner);uint written;Win(WriteFile(h,raw,(uint)raw.Length,out written,IntPtr.Zero));Require(written==raw.Length);Win(FlushFileBuffers(h));
   }
  }
  IDictionary<string,object> Manifest(SafeFileHandle batch,string plan){
   using(var h=Relative(batch,"manifest.json",false,ReadFileAccess,1,FileOpen)){
    Private(h,owner);var i=Info(h);Require(i.Links==1&&i.Volume==rootInfo.Volume&&(i.Attributes&~(Normal|0x20u))==0);SingleStream(h,Size(i));
    var m=Dict(json.DeserializeObject(new UTF8Encoding(false,true).GetString(ReadAll(h,32768))));Exact(m,"version planId createdAt actions");
    Require(Number(m["version"])==5&&Str(m["planId"])==plan&&Number(m["createdAt"])>0);Actions(m["actions"],true);return m;
   }
  }
  List<object> Inventory(SafeFileHandle batch,IDictionary<string,object> m,out int unverified){
   var list=new List<object>();unverified=0;
   foreach(var a in Actions(m["actions"],true)){Tick();string name=Str(a["path"]);
    try{using(var h=OpenRegular(batch,name,false)){var s=Measure(h);Require(s.Stable==Str(a["identity"])&&s.Bytes==Number(a["bytes"]));list.Add(Action(name,s,Str(a["id"])));}}
    catch(Win32Exception e){if(!Absent(e))unverified++;}catch(InvalidOperationException){Tick();unverified++;}}
   return list;
  }
  object ListBatches(){
   var batches=new List<object>();int unverified=0,visited=0;bool truncated=false;
   SafeFileHandle q;try{q=OpenDir(root,Q,FileOpen);}catch(Win32Exception e){if(!Absent(e))throw;return Obj("batches",batches,"truncated",false,"unverified",0,"purgeEnabled",purgeEnabled);}
   using(q)foreach(string name in Names(q,201)){if(++visited>200||batches.Count>=20){truncated=true;break;}if(!Uuid.IsMatch(name))continue;
    try{using(var batch=OpenDir(q,name,FileOpen)){var m=Manifest(batch,name);int bad;var a=Inventory(batch,m,out bad);unverified+=bad;long bytes=0;foreach(var x in a)bytes+=Number(Dict(x)["bytes"]);if(a.Count>0)batches.Add(Obj("quarantineId",name,"createdAt",m["createdAt"],"count",a.Count,"bytes",bytes));}}
    catch(Win32Exception){unverified++;}catch(InvalidOperationException){Tick();unverified++;}}
   return Obj("batches",batches,"truncated",truncated,"unverified",unverified,"purgeEnabled",purgeEnabled);
  }
  object Receipt(string plan,string status,List<IDictionary<string,object>> actions){var list=new List<object>();foreach(var a in actions)list.Add(Obj("id",a["id"],"status",status));return Obj("planId",plan,"status",status,"actions",list);}
  void Apply(string plan,List<IDictionary<string,object>> actions){
   LockRun(delegate{
    var held=new List<SafeFileHandle>();var records=new List<IDictionary<string,object>>();
    try{
     foreach(var a in actions){Tick();var h=OpenRegular(root,Str(a["path"]),true);held.Add(h);var s=Measure(h);Check(s,a);var record=new Dictionary<string,object>(a);record.Add("identity",s.Stable);records.Add(record);}
     using(var q=OpenDir(root,Q,FileOpenIf))using(var batch=OpenDir(q,plan,FileCreate)){
      WriteManifest(batch,plan,records);
      for(int i=0;i<held.Count;i++){var a=records[i];var s=Measure(held[i]);Check(s,a,Str(a["identity"]));Tick();Move(held[i],batch,Str(a["path"]));Require(Measure(held[i]).Stable==s.Stable);}
     }
    }finally{foreach(var h in held)h.Dispose();}
   });
  }
  void Recover(string plan,string batchId,string op,List<IDictionary<string,object>> actions){
   LockRun(delegate{
    using(var q=OpenDir(root,Q,FileOpen))using(var batch=OpenDir(q,batchId,FileOpen)){
     var known=Actions(Manifest(batch,batchId)["actions"],true);
     var held=new List<SafeFileHandle>();var identities=new List<string>();
     try{
      foreach(var a in actions){Tick();var record=known.Find(x=>Str(x["id"])==Str(a["id"])&&Str(x["path"])==Str(a["path"]));Require(record!=null);
       string identity=Str(record["identity"]),name=Str(a["path"]);var h=OpenRegular(batch,name,true);held.Add(h);Check(Measure(h),a,identity);identities.Add(identity);if(op=="restore")Missing(root,name);}
      for(int i=0;i<held.Count;i++){var h=held[i];var a=actions[i];string name=Str(a["path"]);Check(Measure(h),a,identities[i]);Tick();
       if(op=="restore"){Move(h,root,name);Require(Measure(h).Stable==identities[i]);}
       else{MarkDelete(h);h.Dispose();Missing(batch,name);}
      }
     }finally{foreach(var h in held)h.Dispose();}
    }
   });
  }
  public object Run(string op,IDictionary<string,object> a){
   if(op=="scan"){Exact(a,"");return Scan();}
   if(op=="list"){Exact(a,"");return ListBatches();}
   if(op=="apply"){Exact(a,"planId actions expiresAt");expires=Number(a["expiresAt"]);Require(expires<=Now()+300000);Tick();string plan=Str(a["planId"]);Require(Uuid.IsMatch(plan));var actions=Actions(a["actions"],false);Apply(plan,actions);return Receipt(plan,"quarantined",actions);}
   Require(op=="prepareRecovery"||op=="applyRecovery");
   Exact(a,op=="prepareRecovery"?"quarantineId operation":"quarantineId operation planId actions expiresAt");
   string id=Str(a["quarantineId"]),operation=Str(a["operation"]);Require(Uuid.IsMatch(id)&&(operation=="restore"||(operation=="purge"&&purgeEnabled)));
   if(op=="prepareRecovery"){using(var q=OpenDir(root,Q,FileOpen))using(var batch=OpenDir(q,id,FileOpen)){int bad;var list=Inventory(batch,Manifest(batch,id),out bad);return Obj("actions",list,"truncated",bad>0);}}
   expires=Number(a["expiresAt"]);Require(expires<=Now()+300000);Tick();string p=Str(a["planId"]);Require(Uuid.IsMatch(p));var selected=Actions(a["actions"],false);Recover(p,id,operation,selected);return Receipt(p,operation=="restore"?"restored":"purged",selected);
  }
 }
 public static bool Probe(){using(var id=WindowsIdentity.GetCurrent())return id.User!=null&&!id.User.Equals(SystemSid)&&!(new WindowsPrincipal(id)).IsInRole(WindowsBuiltInRole.Administrator)&&Environment.Is64BitProcess;}
 public static string Run(string input){Require(Probe()&&input!=null&&Encoding.UTF8.GetByteCount(input)<=65536);var json=new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=20};var req=Dict(json.DeserializeObject(input));Exact(req,"root op purgeEnabled args");Require(req["purgeEnabled"] is bool);using(var engine=new Engine(Str(req["root"]),(bool)req["purgeEnabled"]))return json.Serialize(engine.Run(Str(req["op"]),Dict(req["args"])));}
}
