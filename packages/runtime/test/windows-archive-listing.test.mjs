import test from 'node:test';
import assert from 'node:assert/strict';
import {windowsArchiveEntryKey,windowsArchiveExpandedSize,MAX_ARCHIVE_EXPANDED_BYTES} from '../src/tools/files-archive-safety.mjs';
const row=(name,n=5,mode='-rw-rw-rw-',month='���')=>`${mode}  0 0      0           ${n} ${month} 01 12:20 ${name}`;
test('native Windows tar and zip numeric-owner rows accept bounded localized metadata and exact names',()=>{
 assert.equal(windowsArchiveExpandedSize([row('nest/',0,'drwxrwxrwx'),row('nest/a file.txt'),row('nest/файл.txt',2,'-rw-rw-rw-','Jan'),''],['nest/','nest/a file.txt','nest/файл.txt']),7);
 assert.equal(windowsArchiveExpandedSize([row('./',0,'drwxrwxrwx'),row('./file.txt'),''],['./','./file.txt']),5);
 assert.equal(windowsArchiveExpandedSize([''],[]),0);
});
test('reject malformed or ambiguous Windows verbose rows before extraction',()=>{
 for(const lines of [[row('other.txt'),''],[row('a.txt'),'',''],[row('a.txt'),'fake'],[row('a.txt',1,'lrwxrwxrwx'),''],[row('a.txt',-1),''],[row('a.txt',MAX_ARCHIVE_EXPANDED_BYTES+1),''],[row('a.txt').replace('01 12:20','32 12:20'),''],[row('a.txt').replace('0 0      0','0 user group'),'']]) assert.throws(()=>windowsArchiveExpandedSize(lines,['a.txt']));
 assert.throws(()=>windowsArchiveExpandedSize([row('nest/',1,'drwxrwxrwx'),''],['nest/']));
 assert.throws(()=>windowsArchiveExpandedSize([row('a.txt'),row('A.TXT'),''],['a.txt','A.TXT']),/duplicate/);
 assert.throws(()=>windowsArchiveExpandedSize([row('a/b'),row('a'),''],['a/b','a']),/regular-file ancestor/);
 assert.throws(()=>windowsArchiveExpandedSize([row('a'),row('a/b'),''],['a','a/b']),/regular-file ancestor/);
});
test('Windows path admission rejects traversal, ADS, devices, aliases and lossy names',()=>{
 for(const name of ['C:foo','C:/foo','/foo','../foo','a/../b','a//b','a\\b','a:stream','CON','con.txt','CON .txt','COM1.txt','LPT².log','CONIN$','foo.','foo ','a/./b','a\u0001b','a�b','a?b','a|b','LONGFI~1.TXT','sub/ABC~123','a'.repeat(4097)]) assert.equal(windowsArchiveEntryKey(name),null,name);
 assert.equal(windowsArchiveEntryKey('./a file.txt'),'A FILE.TXT');
 assert.equal(windowsArchiveEntryKey('a/b/'),'A/B');
});
