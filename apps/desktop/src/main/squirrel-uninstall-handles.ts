/** Standard-user cleanup after the genuine Squirrel uninstaller exits.
 * No elevated authority, update authorization, recursive deletion or user-data
 * path is provided. All deletion targets are validated, held kernel objects. */
export const WINDOWS_UNINSTALL_FINALIZER_CS = String.raw`
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Diagnostics;using System.Security.AccessControl;using System.Security.Cryptography;using System.Security.Principal;using System.Runtime.InteropServices;using Microsoft.Win32;using Microsoft.Win32.SafeHandles;
public static class MuxCodeUninstallFinalizer {
 const string HelperPin="0ae2c4de192bf40cc623d59f52b6b2f57f2792a7f7aa7085487dcf31f1f41270",DeadPin="36a9e7f1c95b82ffb99743e0c5c4ce95d83c9a430aac59f84ef3cbfab6145068";
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attr;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [StructLayout(LayoutKind.Sequential,Pack=1)]struct Disposition{[MarshalAs(UnmanagedType.U1)]public bool Delete;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFileW(string p,uint access,uint share,IntPtr sa,uint mode,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder b,uint n,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,ref Disposition value,uint size);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFileAttributesW(string p);
 [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetExitCodeProcess(IntPtr h,out uint exit);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long created,out long exited,out long kernel,out long user);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageNameW(IntPtr h,uint flags,StringBuilder name,ref int size);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int kind,out int value,int size,out int used);
 sealed class Refusal:Exception{public readonly string Code;public Refusal(string c){Code=c;}}
 static void Need(bool yes,string code){if(!yes)throw new Refusal(code);}
 static string Canonical(string p){Need(p!=null&&System.Text.RegularExpressions.Regex.IsMatch(p,@"^[A-Za-z]:\\")&&p.Length<240&&p.IndexOf(':',2)<0&&!p.Contains("/")&&String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase),"UNINSTALL_PATH_REFUSED");if(p.Length==3)return p;foreach(string c in p.Substring(3).Split('\\'))Need(c.Length>0&&!c.EndsWith(".")&&!c.EndsWith(" ")&&!System.Text.RegularExpressions.Regex.IsMatch(c,@"[\x00-\x1f<>:""|?*]|^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)",System.Text.RegularExpressions.RegexOptions.IgnoreCase),"UNINSTALL_PATH_REFUSED");return p;}
 static Info Inspect(SafeFileHandle h,string p,bool dir){Info i=new Info();Need(h!=null&&!h.IsInvalid&&GetFileInformationByHandle(h,out i),"UNINSTALL_HANDLE_REFUSED");Need((i.Attr&0x400)==0&&((i.Attr&16)!=0)==dir&&(dir||i.Links==1),"UNINSTALL_ALIAS_REFUSED");var b=new StringBuilder(1024);uint n=GetFinalPathNameByHandleW(h,b,1024,0);Need(n>0&&n<1024&&String.Equals(b.ToString(),@"\\?\"+p,StringComparison.OrdinalIgnoreCase),"UNINSTALL_IDENTITY_REFUSED");return i;}
 static void Acl(string p,bool dir,string owner){FileSystemSecurity s=dir?(FileSystemSecurity)Directory.GetAccessControl(p,AccessControlSections.Access|AccessControlSections.Owner):File.GetAccessControl(p,AccessControlSections.Access|AccessControlSections.Owner);string actual=s.GetOwner(typeof(SecurityIdentifier)).Value;Need(actual==owner||actual=="S-1-5-18"||actual=="S-1-5-32-544","UNINSTALL_OWNER_REFUSED");foreach(FileSystemAccessRule rule in s.GetAccessRules(true,true,typeof(SecurityIdentifier))){if(rule.AccessControlType!=AccessControlType.Allow||(rule.PropagationFlags&PropagationFlags.InheritOnly)!=0)continue;long rights=(long)rule.FileSystemRights;if((rights&(852310L|0x10000000L|0x40000000L))!=0){string sid=rule.IdentityReference.Value;Need(sid==owner||sid=="S-1-5-18"||sid=="S-1-5-32-544","UNINSTALL_WRITER_REFUSED");}}}
 sealed class Node:IDisposable{
  public readonly string Path;public readonly bool DirectoryNode;readonly Info original;SafeFileHandle handle;FileStream stream;
  public Node(string p,bool dir,bool deletion,string owner){Path=Canonical(p);DirectoryNode=dir;handle=CreateFileW(p,(dir?0x80u:0x80000000u)|(deletion?0x10000u:0u),dir?3u:1u,IntPtr.Zero,3,dir?0x02200000u:0x00200000u,IntPtr.Zero);try{original=Inspect(handle,p,dir);if(owner!=null)Acl(p,dir,owner);if(!dir)stream=new FileStream(handle,FileAccess.Read,65536,false);}catch{Dispose();throw;}}
  public void Stable(){var i=Inspect(handle,Path,DirectoryNode);Need(i.Volume==original.Volume&&i.IndexHigh==original.IndexHigh&&i.IndexLow==original.IndexLow&&(DirectoryNode||i.SizeHigh==original.SizeHigh&&i.SizeLow==original.SizeLow&&i.Write.dwHighDateTime==original.Write.dwHighDateTime&&i.Write.dwLowDateTime==original.Write.dwLowDateTime),"UNINSTALL_IDENTITY_REFUSED");}
  public void Hash(string expected,long length){Stable();Need(stream!=null&&stream.Length==length,"UNINSTALL_HASH_REFUSED");stream.Position=0;using(var h=SHA256.Create())Need(BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==expected,"UNINSTALL_HASH_REFUSED");Stable();}
  public void HelperHash(){Stable();Need(stream!=null&&stream.Length>0&&stream.Length<=8*1024*1024,"UNINSTALL_HASH_REFUSED");Hash(HelperPin,stream.Length);}
  public void Delete(){Stable();var d=new Disposition{Delete=true};Need(SetFileInformationByHandle(handle,4,ref d,(uint)Marshal.SizeOf(typeof(Disposition))),"UNINSTALL_DELETE_REFUSED");Dispose();}
  public void Dispose(){if(stream!=null){stream.Dispose();stream=null;}if(handle!=null){handle.Dispose();handle=null;}}
 }
 sealed class Parent:IDisposable{
  IntPtr h;
  public Parent(int pid,string ticks,string path,string owner){Need(pid>0,"UNINSTALL_PARENT_REFUSED");h=OpenProcess(0x00101000,false,pid);try{Need(h!=IntPtr.Zero,"UNINSTALL_PARENT_REFUSED");long c,e,k,u;Need(GetProcessTimes(h,out c,out e,out k,out u)&&DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)==ticks,"UNINSTALL_PARENT_REFUSED");var b=new StringBuilder(1024);int n=1024;Need(QueryFullProcessImageNameW(h,0,b,ref n)&&String.Equals(b.ToString(),path,StringComparison.OrdinalIgnoreCase),"UNINSTALL_PARENT_REFUSED");IntPtr token;Need(OpenProcessToken(h,8,out token),"UNINSTALL_PARENT_REFUSED");try{using(var id=new WindowsIdentity(token))Need(id.User.Value==owner,"UNINSTALL_PARENT_REFUSED");int session,raised,used;Need(GetTokenInformation(token,12,out session,4,out used)&&session==Process.GetCurrentProcess().SessionId&&GetTokenInformation(token,20,out raised,4,out used)&&raised==0,"UNINSTALL_PARENT_REFUSED");}finally{CloseHandle(token);}Need(WaitForSingleObject(h,0)==258,"UNINSTALL_PARENT_REFUSED");}catch{Dispose();throw;}}
  public uint Wait(){Need(WaitForSingleObject(h,300000)==0,"UNINSTALL_PARENT_TIMEOUT");uint code;Need(GetExitCodeProcess(h,out code),"UNINSTALL_EXIT_UNOBSERVABLE");return code;}
  public void Dispose(){if(h!=IntPtr.Zero){CloseHandle(h);h=IntPtr.Zero;}}
 }
 static bool Absent(string p){if(GetFileAttributesW(p)!=0xffffffff)return false;int e=Marshal.GetLastWin32Error();Need(e==2||e==3,"UNINSTALL_ABSENCE_REFUSED");return true;}
 static bool VersionDirectory(string name){return System.Text.RegularExpressions.Regex.IsMatch(name,@"^app-(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$");}
 static void Record(string control,string code,bool removed,uint? exit,int files){if(control==null)return;string json="{\"schema\":1,\"code\":\""+code+"\",\"rootRemoved\":"+(removed?"true":"false")+",\"actualUpdaterExit\":"+(exit.HasValue?exit.Value.ToString(System.Globalization.CultureInfo.InvariantCulture):"null")+",\"verifiedResidualFiles\":"+files.ToString(System.Globalization.CultureInfo.InvariantCulture)+",\"userDataTouched\":false}";using(var f=new FileStream(System.IO.Path.Combine(control,"RESULT.json"),FileMode.CreateNew,FileAccess.Write,FileShare.Read)){byte[] b=new UTF8Encoding(false).GetBytes(json);f.Write(b,0,b.Length);f.Flush(true);}}
 static int RemoveResidue(string root,string owner){
  var parents=new List<Node>();var directories=new List<Node>();var files=new List<Node>();
  try{
   // Pin every ancestor against rename/reparse replacement, but leave its ACL
   // unchanged. The installation and each deletion object have their own ACL checks.
   var ancestor=new List<string>();for(string at=System.IO.Path.GetDirectoryName(root);at!=null;at=System.IO.Path.GetDirectoryName(at))ancestor.Add(at);ancestor.Reverse();foreach(string at in ancestor)parents.Add(new Node(at,true,false,null));
   var bound=new Node(root,true,true,owner);directories.Add(bound);bool dead=false;int entries=0;
   foreach(string entry in Directory.GetFileSystemEntries(root)){
    Need(++entries<=36,"UNINSTALL_INVENTORY_REFUSED");string name=System.IO.Path.GetFileName(entry);uint attr=GetFileAttributesW(entry);Need(attr!=0xffffffff&&(attr&0x400)==0,"UNINSTALL_ALIAS_REFUSED");
    if((attr&16)!=0){Need(VersionDirectory(name),"UNINSTALL_UNEXPECTED_RESIDUE");var dir=new Node(entry,true,true,owner);directories.Add(dir);string[] nested=Directory.GetFileSystemEntries(entry);Need(nested.Length<=1,"UNINSTALL_UNEXPECTED_RESIDUE");if(nested.Length==1){Need(System.IO.Path.GetFileName(nested[0])=="squirrel.exe","UNINSTALL_UNEXPECTED_RESIDUE");var file=new Node(nested[0],false,true,owner);files.Add(file);file.HelperHash();}}
    else{Need(name=="Update.exe"||name==".dead","UNINSTALL_UNEXPECTED_RESIDUE");var file=new Node(entry,false,true,owner);files.Add(file);if(name==".dead"){Need(!dead,"UNINSTALL_INVENTORY_REFUSED");dead=true;file.Hash(DeadPin,1);}else file.HelperHash();}
   }
   Need(dead,"UNINSTALL_MARKER_REQUIRED");
   // Re-enumeration must match the held inventory before the first deletion.
   var expected=new HashSet<string>(StringComparer.OrdinalIgnoreCase);foreach(Node f in files)expected.Add(f.Path);for(int j=1;j<directories.Count;j++)expected.Add(directories[j].Path);var found=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
   foreach(string p in Directory.GetFileSystemEntries(root)){uint a=GetFileAttributesW(p);Need(a!=0xffffffff&&(a&0x400)==0,"UNINSTALL_ALIAS_REFUSED");Need(expected.Contains(p),"UNINSTALL_INVENTORY_CHANGED");found.Add(p);if((a&16)!=0)foreach(string q in Directory.GetFileSystemEntries(p)){uint b=GetFileAttributesW(q);Need(b!=0xffffffff&&(b&0x400)==0,"UNINSTALL_ALIAS_REFUSED");found.Add(q);}}Need(expected.SetEquals(found),"UNINSTALL_INVENTORY_CHANGED");
   foreach(Node p in parents)p.Stable();foreach(Node d in directories)d.Stable();foreach(Node f in files)f.Stable();
   foreach(Node f in files)f.Delete();for(int j=directories.Count-1;j>=0;j--)directories[j].Delete();
   var timer=Stopwatch.StartNew();while(!Absent(root)&&timer.ElapsedMilliseconds<5000)System.Threading.Thread.Sleep(20);Need(Absent(root),"UNINSTALL_ROOT_RETAINED");return files.Count;
  }finally{foreach(Node f in files)f.Dispose();for(int j=directories.Count-1;j>=0;j--)directories[j].Dispose();for(int j=parents.Count-1;j>=0;j--)parents[j].Dispose();}
 }
 public static void Run(string root,int parentPid,string parentTicks,string owner,string nonce,string control){
  string code="UNINSTALL_NATIVE_REFUSED";bool removed=false;uint? exit=null;int files=0;bool controlValid=false;Node controlLease=null;var controlParents=new List<Node>();
  try{
   var identity=WindowsIdentity.GetCurrent();Need(identity.User.Value==owner&&owner!="S-1-5-18","UNINSTALL_OWNER_REFUSED");int raised,used;Need(GetTokenInformation(identity.Token,20,out raised,4,out used)&&raised==0,"UNINSTALL_OWNER_REFUSED");
   string local=Canonical(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));root=Canonical(root);Need(String.Equals(root,System.IO.Path.Combine(local,"muse_code_desktop_windows"),StringComparison.OrdinalIgnoreCase),"UNINSTALL_INSTALLATION_BOUNDARY");
   Need(System.Text.RegularExpressions.Regex.IsMatch(nonce??"",@"^[a-f0-9-]{36}$"),"UNINSTALL_CONTROL_REFUSED");control=Canonical(control);Need(String.Equals(control,System.IO.Path.Combine(local,"Temp","MuxCodeUninstall-"+nonce),StringComparison.OrdinalIgnoreCase),"UNINSTALL_CONTROL_REFUSED");
   var ancestors=new List<string>();for(string at=System.IO.Path.GetDirectoryName(control);at!=null;at=System.IO.Path.GetDirectoryName(at))ancestors.Add(at);ancestors.Reverse();foreach(string at in ancestors)controlParents.Add(new Node(at,true,false,null));
   controlLease=new Node(control,true,false,owner);foreach(string p in Directory.GetFileSystemEntries(control))Need(System.IO.Path.GetFileName(p)!="READY"&&System.IO.Path.GetFileName(p)!="RESULT.json","UNINSTALL_CONTROL_REFUSED");controlValid=true;
    string updater=System.IO.Path.Combine(root,"Update.exe");using(var parent=new Parent(parentPid,parentTicks,updater,owner)){using(var image=new Node(updater,false,false,owner)){image.HelperHash();using(var ready=new FileStream(System.IO.Path.Combine(control,"READY"),FileMode.CreateNew,FileAccess.Write,FileShare.Read)){byte[] b=Encoding.ASCII.GetBytes(nonce);ready.Write(b,0,b.Length);ready.Flush(true);}exit=parent.Wait();Need(exit.Value==0,"UNINSTALL_UPDATER_NONZERO");}}
    using(var registration=Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\muse_code_desktop_windows"))Need(registration==null,"UNINSTALL_REGISTRATION_RETAINED");
    Need(Absent(System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"MuxCode.lnk"))&&Absent(System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"MuxCode.lnk")),"UNINSTALL_SHORTCUT_RETAINED");
    files=RemoveResidue(root,owner);removed=true;code="UNINSTALL_FINALIZED";
  }catch(Refusal e){code=e.Code;}catch{code="UNINSTALL_NATIVE_REFUSED";}
  try{if(controlValid){try{foreach(Node p in controlParents)p.Stable();controlLease.Stable();Record(control,code,removed,exit,files);}catch{}}}
  finally{if(controlLease!=null)controlLease.Dispose();for(int j=controlParents.Count-1;j>=0;j--)controlParents[j].Dispose();}
 }
}
`;
