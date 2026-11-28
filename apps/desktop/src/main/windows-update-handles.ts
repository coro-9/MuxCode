/** Windows kernel handles for the existing update helper. This does not issue
 * native trust: protected time/witness/one-use authorization remain mandatory
 * installer-owned dependencies. Embedded so the helper loads exact build bytes. */
export const WINDOWS_UPDATE_HANDLES_CS = String.raw`
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Diagnostics;using System.Security.Cryptography;using System.Security.Principal;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public static class MuxCodeUpdateHandles {
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attr;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFileW(string p,uint a,uint share,IntPtr sa,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder b,uint n,uint f);
 [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long created,out long exited,out long kernel,out long user);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageNameW(IntPtr h,uint flags,StringBuilder name,ref int size);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int kind,out int value,int size,out int used);
 static void Need(bool ok){if(!ok)throw new InvalidOperationException("UPDATE_NATIVE_HANDLE_REFUSED");}
 public static string Canonical(string p){Need(p!=null&&System.Text.RegularExpressions.Regex.IsMatch(p,@"^[A-Za-z]:\\")&&p.Length<240&&p.IndexOf(':',2)<0&&!p.Contains("/")&&!p.Contains("~")&&String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase));foreach(string c in p.Substring(3).Split('\\'))Need(c.Length>0&&!c.EndsWith(".")&&!c.EndsWith(" ")&&!System.Text.RegularExpressions.Regex.IsMatch(c,@"[\x00-\x1f<>:""|?*]|^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)",System.Text.RegularExpressions.RegexOptions.IgnoreCase));return p;}
 static Info Check(SafeFileHandle h,string expected,bool directory){Info i=new Info();Need(!h.IsInvalid&&GetFileInformationByHandle(h,out i));Need((i.Attr&(0x400u|0x40000u|0x400000u))==0&&((i.Attr&16)!=0)==directory&&(directory||i.Links==1));var b=new StringBuilder(1024);uint n=GetFinalPathNameByHandleW(h,b,1024,0);Need(n>0&&n<1024&&String.Equals(b.ToString(),@"\\?\"+expected,StringComparison.OrdinalIgnoreCase));return i;}
 public sealed class FileLease:IDisposable {
  readonly List<SafeFileHandle> dirs=new List<SafeFileHandle>();readonly SafeFileHandle file;readonly FileStream stream;readonly string path;readonly Info identity;
  public readonly long Length;
  public FileLease(string p,long cap){path=Canonical(p);Need(cap>0);try{string at=Path.GetPathRoot(p);var parts=p.Substring(3).Split('\\');for(int j=0;j<parts.Length;j++){if(j>0)at=Path.Combine(at,parts[j-1]);var h=CreateFileW(at,0x80,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);dirs.Add(h);Check(h,at,true);}file=CreateFileW(p,0x80000000,1,IntPtr.Zero,3,0x00200000,IntPtr.Zero);identity=Check(file,p,false);stream=new FileStream(file,FileAccess.Read,65536,false);Length=stream.Length;Need(Length>0&&Length<=cap);}catch{Dispose();throw;}}
  void Stable(){var i=Check(file,path,false);Need(i.Volume==identity.Volume&&i.IndexHigh==identity.IndexHigh&&i.IndexLow==identity.IndexLow&&stream.Length==Length);}
  public string Hash(bool sha1){Stable();stream.Position=0;using(HashAlgorithm h=sha1?(HashAlgorithm)SHA1.Create():SHA256.Create()){string s=BitConverter.ToString(h.ComputeHash(stream)).Replace("-","").ToLowerInvariant();Stable();return s;}}
  public bool ExactText(string expected){byte[] b=Encoding.UTF8.GetBytes(expected);Need(Length<=4096);Stable();stream.Position=0;byte[] a=new byte[(int)Length];int at=0;while(at<a.Length){int n=stream.Read(a,at,a.Length-at);Need(n>0);at+=n;}Stable();if(a.Length!=b.Length)return false;for(int j=0;j<a.Length;j++)if(a[j]!=b[j])return false;return true;}
  public void Dispose(){if(stream!=null)stream.Dispose();else if(file!=null)file.Dispose();for(int j=dirs.Count-1;j>=0;j--)dirs[j].Dispose();dirs.Clear();}
 }
 public sealed class ParentLease:IDisposable {
  IntPtr handle;
  public ParentLease(int pid,string ticks,string executable,string owner){Need(pid>0);Canonical(executable);handle=OpenProcess(0x00101000,false,pid);try{Need(handle!=IntPtr.Zero);long c,e,k,u;Need(GetProcessTimes(handle,out c,out e,out k,out u)&&DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)==ticks);var b=new StringBuilder(1024);int size=1024;Need(QueryFullProcessImageNameW(handle,0,b,ref size)&&String.Equals(b.ToString(),executable,StringComparison.OrdinalIgnoreCase));IntPtr token;Need(OpenProcessToken(handle,8,out token));try{using(var id=new WindowsIdentity(token))Need(id.User.Value==owner&&id.User.Value==WindowsIdentity.GetCurrent().User.Value);int session,raised,currentRaised,used;Need(GetTokenInformation(token,12,out session,4,out used)&&session==Process.GetCurrentProcess().SessionId&&GetTokenInformation(token,20,out raised,4,out used)&&GetTokenInformation(WindowsIdentity.GetCurrent().Token,20,out currentRaised,4,out used)&&raised==currentRaised);}finally{CloseHandle(token);}Need(WaitForSingleObject(handle,0)==258);}catch{Dispose();throw;}}
  public bool Wait(int milliseconds){Need(handle!=IntPtr.Zero&&milliseconds>=0&&milliseconds<=120000);uint r=WaitForSingleObject(handle,(uint)milliseconds);Need(r==0||r==258);return r==0;}
  public void Dispose(){if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
 }
}
`;
