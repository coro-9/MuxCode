// Read-only data preservation lease. Kernel identity/ancestor pinning follows
// the unchanged MuxCodeUpdateHandles.FileLease; only zero-length data is allowed.
// It never authorizes updates, executes input, or changes source permissions.
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
using MuxCode.UpdateTrust;
namespace MuxCode.Campaign2Repair {
 public sealed class RepairDataLease:IDisposable {
  [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attr;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr sa,uint mode,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder path,uint length,uint flags);
  readonly List<SafeFileHandle> directories=new List<SafeFileHandle>();readonly string path;readonly bool directory;SafeFileHandle file;FileStream stream;Info original;
  public readonly long Length;
  static Info Check(SafeFileHandle h,string expected,bool dir){Info i=new Info();RepairJournal.Need(h!=null&&!h.IsInvalid&&GetFileInformationByHandle(h,out i),"REPAIR_DATA_HANDLE");RepairJournal.Need((i.Attr&(0x400u|0x40000u|0x400000u))==0&&((i.Attr&16)!=0)==dir&&(dir||i.Links==1),"REPAIR_DATA_ALIAS");var text=new StringBuilder(1024);uint n=GetFinalPathNameByHandleW(h,text,1024,0);RepairJournal.Need(n>0&&n<1024&&String.Equals(text.ToString(),@"\\?\"+expected,StringComparison.OrdinalIgnoreCase),"REPAIR_DATA_PATH");return i;}
  public RepairDataLease(string p,bool dir,long cap):this(p,dir,cap,false){}
  // Audit mode holds DELETE access to each guarded directory without sharing
  // DELETE. Descendant ancestor handles share DELETE to coexist with that guard.
  // Ordinary preservation mode remains read-only and detects changed paths.
  public RepairDataLease(string p,bool dir,long cap,bool audit){path=MuxCodeUpdateHandles.Canonical(p);directory=dir;try{string at=Path.GetPathRoot(p);var parts=p.Substring(3).Split('\\');for(int j=0;j<parts.Length;j++){if(j>0)at=Path.Combine(at,parts[j-1]);var h=CreateFileW(at,0x80,audit?5u:1u,IntPtr.Zero,3,0x02200000,IntPtr.Zero);directories.Add(h);Check(h,at,true);}file=CreateFileW(p,dir?(audit?0x10080u:0x80u):0x80000000u,1,IntPtr.Zero,3,dir?0x02200000u:0x00200000u,IntPtr.Zero);original=Check(file,p,dir);if(!dir){stream=new FileStream(file,FileAccess.Read,65536,false);Length=stream.Length;RepairJournal.Need(Length>=0&&Length<=cap,"REPAIR_DATA_SIZE");}}catch{Dispose();throw;}}
  public string Hash(bool sha1){Stable();stream.Position=0;using(HashAlgorithm h=sha1?(HashAlgorithm)SHA1.Create():SHA256.Create()){string result=BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant();Stable();return result;}}
  void Stable(){var now=Check(file,path,directory);RepairJournal.Need(now.Volume==original.Volume&&now.IndexHigh==original.IndexHigh&&now.IndexLow==original.IndexLow&&(directory||stream.Length==Length&&now.Write.dwHighDateTime==original.Write.dwHighDateTime&&now.Write.dwLowDateTime==original.Write.dwLowDateTime),"REPAIR_DATA_CHANGED");}
  public void AssertStable(){Stable();}
  public string Hash(){Stable();stream.Position=0;using(var h=SHA256.Create()){string result=BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant();Stable();return result;}}
  public void CopyTo(string target,string expected){Stable();RepairJournal.Need(Hash()==expected,"REPAIR_COPY_SOURCE_CHANGED");stream.Position=0;using(var destination=new FileStream(target,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,FileOptions.WriteThrough)){stream.CopyTo(destination);destination.Flush(true);RepairJournal.Need(destination.Length==Length,"REPAIR_COPY_SIZE");}Stable();}
  public string[] Entries(){RepairJournal.Need(directory,"REPAIR_DATA_NOT_DIRECTORY");Stable();string[] entries=Directory.GetFileSystemEntries(path);Stable();return entries;}
  public void Dispose(){if(stream!=null){stream.Dispose();stream=null;}if(file!=null){file.Dispose();file=null;}for(int j=directories.Count-1;j>=0;j--)directories[j].Dispose();directories.Clear();}
 }
}

namespace MuxCode.Campaign2Repair {
 // Data preservation only: no update authority, process launch, privilege or ACL
 // mutation. The service supplies its existing lifetime and private-ACL checks.
 public sealed class RepairBackupInput {
  public readonly string Relative,Sha256;public readonly long Bytes;
  public RepairBackupInput(string relative,long bytes,string sha256){Relative=relative;Bytes=bytes;Sha256=sha256;}
 }
 public sealed class RepairBackupPlan {
  sealed class Mapping {public string file,relative,sha256;public long bytes;}
  readonly string source,target;readonly Mapping[] rows;readonly byte[] index;readonly string indexHash;
  static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
  const long FileCap=4L*1024*1024*1024;
  static void Need(bool ok,string code){RepairJournal.Need(ok,code);}
  static string Child(string root,string relative){string path=Path.GetFullPath(Path.Combine(root,relative));Need(path.StartsWith(root+"\\",StringComparison.Ordinal),"REPAIR_BACKUP_BOUNDARY");return MuxCodeUpdateHandles.Canonical(path);}
  public RepairBackupPlan(string sourceRoot,string targetRoot,RepairBackupInput[] inputs){
   source=MuxCodeUpdateHandles.Canonical(sourceRoot);target=MuxCodeUpdateHandles.Canonical(targetRoot);
   Need(!source.Equals(target,StringComparison.OrdinalIgnoreCase)&&!target.StartsWith(source+"\\",StringComparison.OrdinalIgnoreCase)&&!source.StartsWith(target+"\\",StringComparison.OrdinalIgnoreCase),"REPAIR_BACKUP_ROOTS_OVERLAP");
   Need(inputs!=null&&inputs.Length<=20000,"REPAIR_BACKUP_ENTRY_CAP");rows=new Mapping[inputs.Length];string previous=null;var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);long total=0;
   for(int i=0;i<inputs.Length;i++){
    var row=inputs[i];Need(row!=null&&row.Relative!=null&&!Path.IsPathRooted(row.Relative),"REPAIR_BACKUP_RELATIVE");
    foreach(string part in row.Relative.Split('\\'))Need(part.Length>0&&part!="."&&part!="..","REPAIR_BACKUP_RELATIVE");
    Need((previous==null||StringComparer.Ordinal.Compare(previous,row.Relative)<0)&&names.Add(row.Relative),"REPAIR_BACKUP_ORDER_OR_ALIAS");previous=row.Relative;
    Need(row.Bytes>=0&&row.Bytes<=FileCap&&RepairJournal.Hex(row.Sha256),"REPAIR_BACKUP_ROW");total=checked(total+row.Bytes);Need(total<=8L*1024*1024*1024,"REPAIR_BACKUP_BYTE_CAP");
    Child(source,row.Relative);string file=i.ToString("D6",System.Globalization.CultureInfo.InvariantCulture)+".bin";Child(target,file);
    rows[i]=new Mapping{file=file,relative=row.Relative,bytes=row.Bytes,sha256=row.Sha256};
   }
   Child(target,"index.json");Child(target,"complete.json");
   var serializer=new System.Web.Script.Serialization.JavaScriptSerializer{MaxJsonLength=8*1024*1024,RecursionLimit=8};
   index=Utf8.GetBytes(serializer.Serialize(new{schema=1,files=rows}));Need(index.Length<=8*1024*1024,"REPAIR_BACKUP_INDEX_CAP");indexHash=RepairJournal.Hash(index);
  }
  public int Count{get{return rows.Length;}}
  public string IndexSha256{get{return indexHash;}}
  static void WriteNew(string path,byte[] bytes,Action<string> verifyCreated){
   using(var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough)){file.Write(bytes,0,bytes.Length);file.Flush(true);}
   verifyCreated(path);using(var held=new RepairDataLease(path,false,8*1024*1024))Need(held.Length==bytes.Length&&held.Hash()==RepairJournal.Hash(bytes),"REPAIR_BACKUP_MANIFEST_READBACK");
  }
  public void Execute(Action guard,Action<string> verifyCreated,Action<int,string> progress){
   Need(guard!=null&&verifyCreated!=null&&progress!=null,"REPAIR_BACKUP_CALLBACK_REQUIRED");guard();
   using(var directory=new RepairDataLease(target,true,0)){
    Need(directory.Entries().Length==0,"REPAIR_BACKUP_FRESH_REQUIRED");WriteNew(Child(target,"index.json"),index,verifyCreated);
    using(var manifest=new RepairDataLease(Child(target,"index.json"),false,8*1024*1024)){
     Need(manifest.Hash()==indexHash,"REPAIR_BACKUP_INDEX_CHANGED");
     for(int i=0;i<rows.Length;i++){
      var row=rows[i];progress(i,RepairJournal.Hash(row.relative));guard();directory.AssertStable();
      string from=Child(source,row.relative),to=Child(target,row.file);
      using(var input=new RepairDataLease(from,false,FileCap)){Need(input.Length==row.bytes,"REPAIR_BACKUP_SOURCE_SIZE");input.CopyTo(to,row.sha256);}
      verifyCreated(to);using(var copy=new RepairDataLease(to,false,FileCap))Need(copy.Length==row.bytes&&copy.Hash()==row.sha256,"REPAIR_BACKUP_READBACK");
     }
     guard();directory.AssertStable();Need(manifest.Hash()==indexHash,"REPAIR_BACKUP_INDEX_CHANGED");
     var serializer=new System.Web.Script.Serialization.JavaScriptSerializer();
     WriteNew(Child(target,"complete.json"),Utf8.GetBytes(serializer.Serialize(new{schema=1,indexSha256=indexHash,files=rows.Length})),verifyCreated);
    }
   }
  }
 }
}
