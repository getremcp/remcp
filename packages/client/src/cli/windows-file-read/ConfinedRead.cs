// Experimental, not exposed to the runtime or relay. Windows NTFS read-only prototype.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

public static class RM_ConfinedRead {
 const uint Dir=0x10, Reparse=0x400, Read=0x100081, DirectoryFlags=0x02200000;
 const int Limit=8*1024*1024;
 static readonly Regex Component=new Regex(@"^[A-Za-z0-9_][A-Za-z0-9_. -]{0,119}\z",RegexOptions.CultureInvariant);
 static readonly Regex Reserved=new Regex(@"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?: *\.|$)",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
 [StructLayout(LayoutKind.Sequential)] struct UnicodeString {public ushort Length,MaximumLength;public IntPtr Buffer;}
 [StructLayout(LayoutKind.Sequential)] struct ObjectAttributes {public uint Length;public IntPtr RootDirectory,ObjectName;public uint Attributes;public IntPtr SecurityDescriptor,SecurityQualityOfService;}
 [StructLayout(LayoutKind.Sequential)] struct IoStatus {public IntPtr Status,Information;}
 [StructLayout(LayoutKind.Sequential)] struct FileInfo {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [StructLayout(LayoutKind.Sequential)] struct BasicInfo {public long Creation,Access,Write,Change;public uint Attributes;}
 [StructLayout(LayoutKind.Sequential)] struct AttributeTag {public uint Attributes,ReparseTag;}
 [DllImport("ntdll.dll")] static extern int NtCreateFile(out IntPtr h,uint access,ref ObjectAttributes a,out IoStatus ios,IntPtr size,uint attrs,uint share,uint disposition,uint options,IntPtr ea,uint eaLength);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string path);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder name,uint size,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetVolumeInformationByHandleW(SafeFileHandle h,StringBuilder name,uint size,out uint serial,out uint maxComponent,out uint flags,StringBuilder fs,uint fsSize);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out FileInfo info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,out BasicInfo info,uint size);
 [DllImport("kernel32.dll",EntryPoint="GetFileInformationByHandleEx",SetLastError=true)] static extern bool GetAttributeTag(SafeFileHandle h,int kind,out AttributeTag info,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,IntPtr buffer,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(SafeFileHandle h,byte[] buffer,uint size,out uint read,IntPtr overlapped);
 static void Require(bool good){if(!good)throw new InvalidOperationException("confined_file_read_refused");}
 static void Win(bool good){if(!good)throw new Win32Exception(Marshal.GetLastWin32Error());}
 static string Hex(byte[] value){return BitConverter.ToString(value).Replace("-","").ToLowerInvariant();}
 static string Digest(byte[] value){using(var h=SHA256.Create())return Hex(h.ComputeHash(value));}
 static bool ValidName(string name){return name!=null&&Component.IsMatch(name)&&!name.EndsWith(".")&&!name.EndsWith(" ")&&!Reserved.IsMatch(name);}
 static void CheckName(string name){Require(ValidName(name));}
 static string[] RootParts(string root){
  Require(root!=null&&root.Length<=300&&Regex.IsMatch(root,@"^[A-Z]:\\")&&root==Path.GetFullPath(root)&&!root.EndsWith("\\"));
  var parts=root.Substring(3).Split('\\');Require(parts.Length>=2);foreach(var part in parts)CheckName(part);return parts;
 }
 static FileInfo Info(SafeFileHandle h){FileInfo i;Win(GetFileInformationByHandle(h,out i));return i;}
 static BasicInfo Basic(SafeFileHandle h){BasicInfo b;Win(GetFileInformationByHandleEx(h,0,out b,(uint)Marshal.SizeOf(typeof(BasicInfo))));return b;}
 static long Bytes(FileInfo i){return (long)(((ulong)i.SizeHigh<<32)|i.SizeLow);}
 static string Id(SafeFileHandle h){
  IntPtr p=Marshal.AllocHGlobal(24);try{Win(GetFileInformationByHandleEx(h,18,p,24));var b=new byte[24];Marshal.Copy(p,b,0,24);return Hex(b);}finally{Marshal.FreeHGlobal(p);}
 }
 static string Name(SafeFileHandle h){var b=new StringBuilder(1024);uint n=GetFinalPathNameByHandleW(h,b,(uint)b.Capacity,0);Require(n>0&&n<b.Capacity);return b.ToString();}
 static void CheckHandle(SafeFileHandle h,string expected,bool directory,uint volume){
  var i=Info(h);AttributeTag t;Win(GetAttributeTag(h,9,out t,(uint)Marshal.SizeOf(typeof(AttributeTag))));
  Require(i.Volume==volume&&(i.Attributes&Reparse)==0&&t.ReparseTag==0&&t.Attributes==i.Attributes&&((i.Attributes&Dir)!=0)==directory&&Name(h)==expected);
 }
 static SafeFileHandle Relative(SafeFileHandle parent,string name,bool directory){
  CheckName(name);IntPtr text=IntPtr.Zero,ustr=IntPtr.Zero;bool retained=false;
  try{
   parent.DangerousAddRef(ref retained);text=Marshal.StringToHGlobalUni(name);
   var u=new UnicodeString{Length=checked((ushort)(name.Length*2)),MaximumLength=checked((ushort)((name.Length+1)*2)),Buffer=text};
   ustr=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeString)));Marshal.StructureToPtr(u,ustr,false);
   var a=new ObjectAttributes{Length=(uint)Marshal.SizeOf(typeof(ObjectAttributes)),RootDirectory=parent.DangerousGetHandle(),ObjectName=ustr,Attributes=0x1040};
   IoStatus ios;IntPtr raw;
   // FILE_OPEN only; directories deny DELETE sharing, leaf denies WRITE and DELETE sharing.
   int status=NtCreateFile(out raw,Read,ref a,out ios,IntPtr.Zero,0,directory?3u:1u,1,0x200000|0x20|(directory?1u:0x40u),IntPtr.Zero,0);
   Require(status==0);var h=new SafeFileHandle(raw,true);if(h.IsInvalid){h.Dispose();Require(false);}return h;
  }finally{if(ustr!=IntPtr.Zero)Marshal.FreeHGlobal(ustr);if(text!=IntPtr.Zero)Marshal.FreeHGlobal(text);if(retained)parent.DangerousRelease();}
 }
 static void CheckStream(SafeFileHandle h,long size){
  IntPtr p=Marshal.AllocHGlobal(65536);
  try{Win(GetFileInformationByHandleEx(h,7,p,65536));int length=Marshal.ReadInt32(p,4);Require(Marshal.ReadInt32(p)==0&&length==14&&Marshal.ReadInt64(p,8)==size&&Marshal.PtrToStringUni(IntPtr.Add(p,24),length/2)=="::$DATA");}finally{Marshal.FreeHGlobal(p);}
 }
 sealed class Tree:IDisposable{
  readonly List<SafeFileHandle> handles=new List<SafeFileHandle>();readonly List<string> names=new List<string>(),ids=new List<string>();readonly uint volume;
  readonly string rootName;readonly SafeFileHandle root;
  public Tree(string path){
   var parts=RootParts(path);string drive=path.Substring(0,3);Require(GetDriveTypeW(drive)==3);
   try{
    var h=CreateFileW(drive,Read,3,IntPtr.Zero,3,DirectoryFlags,IntPtr.Zero);handles.Add(h);Require(!h.IsInvalid);
    string expected=@"\\?\"+drive;names.Add(expected);volume=Info(h).Volume;ids.Add(Id(h));CheckHandle(h,expected,true,volume);
    var fs=new StringBuilder(32);uint serial,max,flags;Win(GetVolumeInformationByHandleW(h,null,0,out serial,out max,out flags,fs,(uint)fs.Capacity));Require(fs.ToString()=="NTFS");
    foreach(var part in parts){h=AddDirectory(h,part);}
    root=h;rootName=names[names.Count-1];
   }catch{Dispose();throw;}
  }
  SafeFileHandle AddDirectory(SafeFileHandle parent,string part){var h=Relative(parent,part,true);handles.Add(h);string expected=names[names.Count-1].TrimEnd('\\')+"\\"+part;names.Add(expected);ids.Add(Id(h));CheckHandle(h,expected,true,volume);return h;}
  public string Proof(){CheckHandle(root,rootName,true,volume);return Digest(Encoding.UTF8.GetBytes("remcp-win-root-v1\n"+rootName+"\n"+Id(root)+"\n"+Basic(root).Creation.ToString(System.Globalization.CultureInfo.InvariantCulture)));}
  void VerifyTree(string proof){Require(handles.Count==names.Count&&handles.Count==ids.Count);for(int i=0;i<handles.Count;i++){CheckHandle(handles[i],names[i],true,volume);Require(Id(handles[i])==ids[i]);}Require(proof==Proof());}
  public DirectoryResult ListDirectory(string proof,string relative){
   Require(proof==Proof()&&relative!=null&&relative.Length<=300);
   var directory=root;
   if(relative.Length>0){var parts=relative.Split('\\');foreach(var part in parts)CheckName(part);foreach(var part in parts)directory=AddDirectory(directory,part);}
   var before=Basic(directory);string directoryId=Id(directory);
   const int capacity=65536,header=88,maxEntries=512,maxScanned=2048;
   var entries=new List<Entry>();var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
   var timer=Stopwatch.StartNew();int scanned=0,omitted=0;bool truncated=false,first=true;
   var buffer=Marshal.AllocHGlobal(capacity);var zero=new byte[capacity];
   try{
    while(!truncated){
     Require(timer.ElapsedMilliseconds<15000);Marshal.Copy(zero,0,buffer,capacity);
     // FileIdExtdDirectoryRestartInfo (20) then FileIdExtdDirectoryInfo (19).
     if(!GetFileInformationByHandleEx(directory,first?20:19,buffer,capacity)){
      int error=Marshal.GetLastWin32Error();if(error==18)break;throw new Win32Exception(error);
     }
     first=false;int offset=0;
     while(true){
      Require(timer.ElapsedMilliseconds<15000&&offset>=0&&offset<=capacity-header);
      var item=IntPtr.Add(buffer,offset);int next=Marshal.ReadInt32(item,0),nameBytes=Marshal.ReadInt32(item,60);
      Require(nameBytes>0&&nameBytes<=510&&nameBytes%2==0&&nameBytes<=capacity-offset-header);
      Require(next==0||(next>=header+nameBytes&&next%8==0&&next<=capacity-offset-header));
      string name=Marshal.PtrToStringUni(IntPtr.Add(item,header),nameBytes/2);
      uint attributes=unchecked((uint)Marshal.ReadInt32(item,56)),tag=unchecked((uint)Marshal.ReadInt32(item,68));
      long bytes=Marshal.ReadInt64(item,40);bool isDir=(attributes&Dir)!=0;
      if(name!="."&&name!=".."){
       if(scanned==maxScanned){truncated=true;break;}scanned++;
       // Listing metadata is advisory, never a read grant. Revalidate every leaf on read.
       if(!ValidName(name)||(attributes&Reparse)!=0||tag!=0||(!isDir&&(attributes&~(0x20u|0x80u))!=0)){omitted++;}
       else{
        Require(seen.Add(name)&&bytes>=0);
        if(entries.Count==maxEntries){truncated=true;break;}
        entries.Add(new Entry{Name=name,Kind=isDir?"directory":"file",Size=isDir?(long?)null:bytes});
       }
      }
      if(next==0)break;offset+=next;
     }
    }
   }finally{Marshal.Copy(zero,0,buffer,capacity);Marshal.FreeHGlobal(buffer);}
   var after=Basic(directory);Require(Id(directory)==directoryId&&before.Creation==after.Creation&&before.Write==after.Write&&before.Change==after.Change&&before.Attributes==after.Attributes);
   VerifyTree(proof);return new DirectoryResult{Entries=entries.ToArray(),Truncated=truncated,Omitted=omitted};
  }
  public Result ReadFile(string expectedProof,string relative){
   Require(expectedProof==Proof()&&relative!=null&&relative.Length>0&&relative.Length<=300);var parts=relative.Split('\\');foreach(var part in parts)CheckName(part);
   var parent=root;for(int i=0;i<parts.Length-1;i++)parent=AddDirectory(parent,parts[i]);
   string expected=names[names.Count-1].TrimEnd('\\')+"\\"+parts[parts.Length-1];
   using(var leaf=Relative(parent,parts[parts.Length-1],false)){
    CheckHandle(leaf,expected,false,volume);var before=Info(leaf);var basic=Basic(leaf);string id=Id(leaf);long size=Bytes(before);
    Require(before.Links==1&&basic.Attributes==before.Attributes&&size>=0&&size<=Limit&&(before.Attributes&~(0x20u|0x80u))==0);CheckStream(leaf,size);
    var content=new byte[(int)size];var block=new byte[65536];int offset=0;var timer=Stopwatch.StartNew();
    try{
     while(offset<content.Length){Require(timer.ElapsedMilliseconds<15000);uint got;Win(RM_ConfinedRead.ReadFile(leaf,block,(uint)Math.Min(block.Length,content.Length-offset),out got,IntPtr.Zero));Require(got>0&&got<=content.Length-offset);Buffer.BlockCopy(block,0,content,offset,(int)got);offset+=(int)got;}
     CheckHandle(leaf,expected,false,volume);var after=Info(leaf);var next=Basic(leaf);CheckStream(leaf,size);
     Require(after.Links==1&&Bytes(after)==size&&after.Attributes==before.Attributes&&Id(leaf)==id&&next.Attributes==basic.Attributes&&next.Creation==basic.Creation&&next.Write==basic.Write&&next.Change==basic.Change);
     VerifyTree(expectedProof);return new Result{Content=content,Sha256=Digest(content)};
    }catch{Array.Clear(content,0,content.Length);throw;}finally{Array.Clear(block,0,block.Length);}
   }
  }
  public void Dispose(){for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();handles.Clear();}
 }
 public sealed class Entry {public string Name,Kind;public long? Size;}
 public sealed class DirectoryResult {public Entry[] Entries;public bool Truncated;public int Omitted;}
 public sealed class Result {public byte[] Content;public string Sha256;}
 public static string Capture(string root){using(var tree=new Tree(root))return tree.Proof();}
 public static Result ReadApproved(string root,string proof,string relative){using(var tree=new Tree(root))return tree.ReadFile(proof,relative);}
 public static DirectoryResult ListApproved(string root,string proof,string relative){using(var tree=new Tree(root))return tree.ListDirectory(proof,relative);}
}
