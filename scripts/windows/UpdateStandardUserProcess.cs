// SYSTEM retains the exact exited parent's standard token and owns the final
// CreateProcessAsUser boundary. No password, token elevation,
// impersonation, debug privilege, or user/helper-owned launch permit exists.
using System;using System.Text;using System.Runtime.InteropServices;using System.Security.Principal;using System.Collections.Generic;using System.IO;
namespace MuxCode.UpdateTrust {
 // Reads enabled Administrators membership from TOKEN_GROUPS with TOKEN_QUERY.
 // No DuplicateToken/CheckTokenMembership call and no token rights expansion.
 public static class QueryOnlyTokenGroups {
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr token,int kind,IntPtr value,int size,out int needed);
  static void Require(bool value,string code){if(!value)throw new InvalidOperationException(code);}
  public static bool HasEnabledAdministrator(IntPtr token){
   int needed;bool first=GetTokenInformation(token,2,IntPtr.Zero,0,out needed);
   Require(!first&&Marshal.GetLastWin32Error()==122&&needed>=4&&needed<=1048576,"TOKEN_GROUPS_SIZE");
   IntPtr data=Marshal.AllocHGlobal(needed);
   try{int used;Require(GetTokenInformation(token,2,data,needed,out used)&&used>=4&&used<=needed,"TOKEN_GROUPS_READ");return ReadEnabledAdministrator(data,used);}
   finally{Marshal.FreeHGlobal(data);}
  }
  internal static bool ReadEnabledAdministrator(IntPtr data,int length){
   Require(data!=IntPtr.Zero&&length>=4&&length<=1048576,"TOKEN_GROUPS_LAYOUT");
   int count=Marshal.ReadInt32(data),offset=IntPtr.Size==8?8:4,stride=IntPtr.Size==8?16:8;
   Require(count>=0&&count<=4096&&(long)offset+(long)count*stride<=length,"TOKEN_GROUPS_LAYOUT");
   long start=data.ToInt64(),end=checked(start+length),sidStart=checked(start+offset+(long)count*stride);bool enabled=false;
   for(int i=0;i<count;i++){
    int at=offset+i*stride;IntPtr sid=Marshal.ReadIntPtr(data,at);long address=sid.ToInt64();
    Require(address>=sidStart&&address<=end-8,"TOKEN_GROUPS_SID");
    int subAuthorities=Marshal.ReadByte(sid,1);Require(Marshal.ReadByte(sid,0)==1&&subAuthorities<=15&&address<=end-(8+4*subAuthorities),"TOKEN_GROUPS_SID");
    uint attributes=unchecked((uint)Marshal.ReadInt32(data,at+IntPtr.Size));
    if(new SecurityIdentifier(sid).Value=="S-1-5-32-544"&&(attributes&4)!=0&&(attributes&0x10)==0)enabled=true;
   }
   // Rejecting any enabled admin group is conservative for restricted tokens.
   return enabled;
  }
 }

 public sealed class StandardUserProcess:IDisposable {
  IntPtr token,process,thread,environment;bool started;string executablePath,feedPath,workingDirectory;public int Pid{get;private set;}public string CreationTicks{get;private set;}
  readonly string sid;readonly int session;
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct Startup{public int Size;public string Reserved,Desktop,Title;public int X,Y,XSize,YSize,XChars,YChars,Fill,Flags;public short Show,ReservedSize;public IntPtr Reserved2,In,Out,Error;}
  [StructLayout(LayoutKind.Sequential)]struct Information{public IntPtr Process,Thread;public int Pid,Tid;}
  [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint rights,bool inherit,int pid);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr value);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long created,out long exited,out long kernel,out long user);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool TerminateProcess(IntPtr h,uint code);
  [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetExitCodeProcess(IntPtr h,out uint code);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr h,uint rights,out IntPtr token);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr h,int kind,out int value,int size,out int used);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool DuplicateTokenEx(IntPtr source,uint access,IntPtr security,int impersonation,int kind,out IntPtr result);
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcessAsUserW(IntPtr token,string application,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string directory,ref Startup startup,out Information result);
  [DllImport("userenv.dll",SetLastError=true)]static extern bool CreateEnvironmentBlock(out IntPtr environment,IntPtr token,bool inherit);
  [DllImport("userenv.dll")]static extern bool DestroyEnvironmentBlock(IntPtr environment);
  static void Need(bool ok,string code){if(!ok)throw new InvalidOperationException(code);}
  void Identity(IntPtr t){using(var id=new WindowsIdentity(t)){Need(id.User.Value==sid&&!QueryOnlyTokenGroups.HasEnabledAdministrator(t),"LAUNCH_STANDARD_TOKEN");}int s,raised,used,ui;Need(GetTokenInformation(t,12,out s,4,out used)&&GetTokenInformation(t,20,out raised,4,out used)&&GetTokenInformation(t,26,out ui,4,out used)&&s==session&&raised==0&&ui==0,"LAUNCH_TOKEN_POLICY");}
  public StandardUserProcess(ProcessIdentityLease parent){
   Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18"&&!parent.Elevated&&parent.IntegrityRid==0x2000&&!parent.HasExited,"LAUNCH_AUTHORITY_PARENT");sid=parent.Sid;session=parent.Session;
   IntPtr p=OpenProcess(0x1000,false,parent.Pid),original=IntPtr.Zero;
   try{Need(p!=IntPtr.Zero,"LAUNCH_PARENT_OPEN");long c,e,k,u;Need(GetProcessTimes(p,out c,out e,out k,out u)&&DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)==parent.CreationTicks,"LAUNCH_PARENT_REUSED");Need(OpenProcessToken(p,0x000b,out original),"LAUNCH_PARENT_TOKEN");Identity(original);
    // Exact primary token duplicate: no added groups, privileges, session or
    // integrity level. Required access is query/duplicate/assign-primary only.
    Need(DuplicateTokenEx(original,0x000b,IntPtr.Zero,1,1,out token),"LAUNCH_DUPLICATE_PRIMARY");Identity(token);
   }catch{Dispose();throw;}finally{if(original!=IntPtr.Zero)CloseHandle(original);if(p!=IntPtr.Zero)CloseHandle(p);}
  }
  public void Prepare(string executable,string feed,string directory){
   Need(token!=IntPtr.Zero&&process==IntPtr.Zero&&environment==IntPtr.Zero,"LAUNCH_STATE");MuxCodeUpdateHandles.Canonical(executable);MuxCodeUpdateHandles.Canonical(feed);MuxCodeUpdateHandles.Canonical(directory);
   Need(Path.GetFileName(executable)=="Update.exe"&&Path.GetDirectoryName(executable)==directory&&feed.StartsWith(Path.Combine(directory,"update-staging")+"\\",StringComparison.OrdinalIgnoreCase),"LAUNCH_FIXED_UPDATE_PATH");
   IntPtr originalEnvironment=IntPtr.Zero;
   try{
    Need(CreateEnvironmentBlock(out originalEnvironment,token,false),"LAUNCH_STANDARD_ENVIRONMENT");
    // Keep only normal Windows path/identity variables. In particular do not
    // inherit CLR profiler, COMPlus, NODE_OPTIONS, loader or arbitrary variables.
    var allowed=new HashSet<string>(new[]{"APPDATA","LOCALAPPDATA","USERPROFILE","USERNAME","USERDOMAIN","TEMP","TMP","COMPUTERNAME"},StringComparer.OrdinalIgnoreCase);
    var env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);int offset=0,total=0;
    while(Marshal.ReadInt16(originalEnvironment,offset)!=0){string value=Marshal.PtrToStringUni(IntPtr.Add(originalEnvironment,offset));Need(value!=null&&(total+=value.Length+1)<32768,"LAUNCH_ENVIRONMENT_CAP");offset+=(value.Length+1)*2;int equal=value.IndexOf('=');if(equal>0&&allowed.Contains(value.Substring(0,equal)))env[value.Substring(0,equal)]=value.Substring(equal+1);}
    env["SystemRoot"]=@"C:\Windows";env["WINDIR"]=@"C:\Windows";env["PATH"]=@"C:\Windows\System32;C:\Windows";env["ProgramData"]=@"C:\ProgramData";env["ComSpec"]=@"C:\Windows\System32\cmd.exe";
    var block=new StringBuilder();foreach(var row in env)block.Append(row.Key).Append('=').Append(row.Value).Append('\0');block.Append('\0');environment=Marshal.StringToHGlobalUni(block.ToString());
    executablePath=executable;feedPath=feed;workingDirectory=directory;
   }finally{if(originalEnvironment!=IntPtr.Zero)DestroyEnvironmentBlock(originalEnvironment);}
  }
  public void Start(){
    Need(environment!=IntPtr.Zero&&process==IntPtr.Zero&&!started,"LAUNCH_NOT_PREPARED");
    var startup=new Startup{Size=Marshal.SizeOf(typeof(Startup)),Desktop=@"winsta0\default",Flags=1,Show=0};Information info;
    bool ok=CreateProcessAsUserW(token,executablePath,new StringBuilder("\""+executablePath+"\" --update \""+feedPath+"\""),IntPtr.Zero,IntPtr.Zero,false,0x00000400|0x08000000,environment,workingDirectory,ref startup,out info);
    if(!ok)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"LAUNCH_CREATE_STANDARD_PROCESS");
    process=info.Process;thread=info.Thread;Pid=info.Pid;started=true;
    IntPtr childToken;Need(OpenProcessToken(process,8,out childToken),"LAUNCH_CHILD_TOKEN");try{Identity(childToken);}finally{CloseHandle(childToken);}
    long c,e,k,u;Need(GetProcessTimes(process,out c,out e,out k,out u),"LAUNCH_CHILD_CREATION");CreationTicks=DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);
  }
  public int Wait(int milliseconds){Need(started&&milliseconds>0&&milliseconds<=120000,"LAUNCH_WAIT_STATE");uint wait=WaitForSingleObject(process,(uint)milliseconds);Need(wait==0,"LAUNCH_STILL_RUNNING_RECOVERY_REQUIRED");uint code;Need(GetExitCodeProcess(process,out code),"LAUNCH_EXIT_CODE");return unchecked((int)code);}
  // Recovery observes an already-created installer only. It never obtains a
  // launch token, creates a process, or turns a missing/reused PID into exit 0.
  // The existing identity lease checks image bytes/path, SID, session, medium
  // integrity, elevation, UIAccess and creation time while retaining its handle.
  public static int ObserveExistingExit(int pid,string creation,string sid,int session,string path,string hash,int milliseconds,string logonSid=null){
   Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18"&&Environment.Is64BitProcess,"LAUNCH_RECOVERY_REQUIRES_SYSTEM");
   long ticks;Need(pid>0&&session>0&&long.TryParse(creation,System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out ticks)&&ticks>0&&ticks<=DateTime.MaxValue.Ticks&&milliseconds>0&&milliseconds<=120000,"LAUNCH_RECOVERY_EXPECTATION");
   ProcessIdentityLease identity;
   try{identity=new ProcessIdentityLease(pid,sid,session,path,hash,false,creation);}
   catch(Exception e){throw new InvalidOperationException("AUTHORITY_PRIOR_EXIT_UNOBSERVABLE_RECOVERY_REQUIRED",e);}
   using(identity){
    Need(!AuthorityDeployment.Production||(logonSid!=null&&identity.LogonSid==logonSid),"LAUNCH_RECOVERY_LOGON_IDENTITY");
    IntPtr observed=OpenProcess(0x00101000,false,pid);
    try{
     Need(observed!=IntPtr.Zero,"AUTHORITY_PRIOR_EXIT_UNOBSERVABLE_RECOVERY_REQUIRED");
     long c,e,k,u;Need(GetProcessTimes(observed,out c,out e,out k,out u)&&DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)==identity.CreationTicks,"LAUNCH_RECOVERY_PROCESS_REUSED");
     uint wait=WaitForSingleObject(observed,(uint)milliseconds);Need(wait==0||wait==258,"LAUNCH_RECOVERY_WAIT_FAILED");Need(wait==0,"AUTHORITY_PRIOR_INSTALLER_STILL_RUNNING");
     uint code;Need(GetExitCodeProcess(observed,out code),"LAUNCH_RECOVERY_EXIT_CODE");return unchecked((int)code);
    }finally{if(observed!=IntPtr.Zero)CloseHandle(observed);}
   }
  }
  public void Dispose(){if(environment!=IntPtr.Zero){Marshal.FreeHGlobal(environment);environment=IntPtr.Zero;}if(thread!=IntPtr.Zero){CloseHandle(thread);thread=IntPtr.Zero;}if(process!=IntPtr.Zero){CloseHandle(process);process=IntPtr.Zero;}if(token!=IntPtr.Zero){CloseHandle(token);token=IntPtr.Zero;}}
 }
}
