// A separate explicit-repair launch boundary. It never exposes an argv API.
// The caller owns an authenticated standard QA peer and pins each image.
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.Security.Principal;using System.Runtime.InteropServices;
using MuxCode.UpdateTrust;
namespace MuxCode.Campaign2Repair {
 public enum RepairCommand { Uninstall,Setup,FixtureUnknownUpdate }
 public sealed class RepairProcess:IDisposable {
  IntPtr token,process,thread,environment;readonly string sid;readonly int session;MuxCodeUpdateHandles.FileLease image;
  public int Pid{get;private set;}public string CreationTicks{get;private set;}
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct Startup{public int Size;public string Reserved,Desktop,Title;public int X,Y,XSize,YSize,XChars,YChars,Fill,Flags;public short Show,ReservedSize;public IntPtr Reserved2,In,Out,Error;}
  [StructLayout(LayoutKind.Sequential)]struct Information{public IntPtr Process,Thread;public int Pid,Tid;}
  [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
  [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long c,out long e,out long k,out long u);
  [DllImport("kernel32.dll")]static extern uint WaitForSingleObject(IntPtr h,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetExitCodeProcess(IntPtr h,out uint exit);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr h,uint access,out IntPtr token);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool GetTokenInformation(IntPtr h,int kind,out int value,int size,out int used);
  [DllImport("advapi32.dll",SetLastError=true)]static extern bool DuplicateTokenEx(IntPtr h,uint access,IntPtr security,int level,int kind,out IntPtr result);
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcessAsUserW(IntPtr token,string application,StringBuilder command,IntPtr ps,IntPtr ts,bool inherit,uint flags,IntPtr environment,string directory,ref Startup startup,out Information info);
  [DllImport("userenv.dll",SetLastError=true)]static extern bool CreateEnvironmentBlock(out IntPtr environment,IntPtr token,bool inherit);
  [DllImport("userenv.dll")]static extern bool DestroyEnvironmentBlock(IntPtr environment);
  void TokenIdentity(IntPtr h){using(var id=new WindowsIdentity(h))RepairJournal.Need(id.User.Value==sid&&!QueryOnlyTokenGroups.HasEnabledAdministrator(h),"REPAIR_STANDARD_TOKEN");int s,raised,ui,used;RepairJournal.Need(GetTokenInformation(h,12,out s,4,out used)&&s==session&&GetTokenInformation(h,20,out raised,4,out used)&&raised==0&&GetTokenInformation(h,26,out ui,4,out used)&&ui==0,"REPAIR_TOKEN_POLICY");}
  public RepairProcess(ProcessIdentityLease peer){RepairJournal.Need(WindowsIdentity.GetCurrent().User.Value=="S-1-5-18"&&!peer.HasExited&&!peer.Elevated&&peer.IntegrityRid==0x2000,"REPAIR_PEER_TOKEN");sid=peer.Sid;session=peer.Session;IntPtr p=OpenProcess(0x1000,false,peer.Pid),source=IntPtr.Zero;try{RepairJournal.Need(p!=IntPtr.Zero,"REPAIR_PEER_OPEN");long c,e,k,u;RepairJournal.Need(GetProcessTimes(p,out c,out e,out k,out u)&&DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)==peer.CreationTicks,"REPAIR_PEER_REUSED");RepairJournal.Need(OpenProcessToken(p,0x000b,out source),"REPAIR_PEER_TOKEN_OPEN");TokenIdentity(source);RepairJournal.Need(DuplicateTokenEx(source,0x000b,IntPtr.Zero,1,1,out token),"REPAIR_PRIMARY_TOKEN");TokenIdentity(token);BuildEnvironment();}catch{Dispose();throw;}finally{if(source!=IntPtr.Zero)CloseHandle(source);if(p!=IntPtr.Zero)CloseHandle(p);}}
  void BuildEnvironment(){IntPtr original=IntPtr.Zero;try{RepairJournal.Need(CreateEnvironmentBlock(out original,token,false),"REPAIR_ENVIRONMENT");var allowed=new HashSet<string>(new[]{"APPDATA","LOCALAPPDATA","USERPROFILE","USERNAME","USERDOMAIN","TEMP","TMP","COMPUTERNAME"},StringComparer.OrdinalIgnoreCase);var result=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);int offset=0,total=0;while(Marshal.ReadInt16(original,offset)!=0){string item=Marshal.PtrToStringUni(IntPtr.Add(original,offset));RepairJournal.Need(item!=null&&(total+=item.Length+1)<32768,"REPAIR_ENVIRONMENT_CAP");offset+=(item.Length+1)*2;int split=item.IndexOf('=');if(split>0&&allowed.Contains(item.Substring(0,split)))result[item.Substring(0,split)]=item.Substring(split+1);}result["SystemRoot"]=@"C:\Windows";result["WINDIR"]=@"C:\Windows";result["PATH"]=@"C:\Windows\System32;C:\Windows";result["ProgramData"]=@"C:\ProgramData";result["ComSpec"]=@"C:\Windows\System32\cmd.exe";var b=new StringBuilder();foreach(var item in result)b.Append(item.Key).Append('=').Append(item.Value).Append('\0');b.Append('\0');environment=Marshal.StringToHGlobalUni(b.ToString());}finally{if(original!=IntPtr.Zero)DestroyEnvironmentBlock(original);}}
  static void FinalImageGate(MuxCodeUpdateHandles.FileLease image,string expectedHash,Action deadline){RepairJournal.Need(deadline!=null&&image.Hash(false)==expectedHash,"REPAIR_LAUNCH_IMAGE_PIN");deadline();}
#if MUXCODE_COMPONENT_TEST
  public static void HashThenDeadlineFixture(string path,string expectedHash,Action deadline){using(var image=new MuxCodeUpdateHandles.FileLease(path,1024*1024))FinalImageGate(image,expectedHash,deadline);}
#endif
  public void Start(RepairCommand command,string executable,string expectedHash,string installRoot,string feed,Action deadline){RepairJournal.Need(process==IntPtr.Zero&&token!=IntPtr.Zero,"REPAIR_LAUNCH_ONCE");MuxCodeUpdateHandles.Canonical(executable);MuxCodeUpdateHandles.Canonical(installRoot);string args,working;
   if(command==RepairCommand.Uninstall){RepairJournal.Need(executable==Path.Combine(installRoot,"Update.exe")&&feed==null,"REPAIR_UNINSTALL_PATH");args="--uninstall --silent";working=installRoot;}
   else if(command==RepairCommand.Setup){RepairJournal.Need(feed==null&&(executable==Path.Combine(RepairContext.Root,@"inputs\SetupB.exe")||executable==Path.Combine(RepairContext.Root,@"inputs\SetupA.exe")),"REPAIR_SETUP_PATH");args="--silent";working=Path.GetDirectoryName(executable);}
   else{RepairJournal.Need(command==RepairCommand.FixtureUnknownUpdate&&executable==Path.Combine(installRoot,"Update.exe")&&feed!=null&&feed.StartsWith(Path.Combine(installRoot,"update-staging")+"\\",StringComparison.OrdinalIgnoreCase),"REPAIR_FIXTURE_UPDATE_PATH");MuxCodeUpdateHandles.Canonical(feed);args="--update \""+feed+"\"";working=installRoot;}
   image=new MuxCodeUpdateHandles.FileLease(executable,2L*1024*1024*1024);var startup=new Startup{Size=Marshal.SizeOf(typeof(Startup)),Desktop=@"winsta0\default",Flags=1,Show=0};Information info;
   // Hash/identity work completes first. The monotonic native time callback is
   // the final check immediately before the only native process creation call.
   FinalImageGate(image,expectedHash,deadline);
   if(!CreateProcessAsUserW(token,executable,new StringBuilder("\""+executable+"\" "+args),IntPtr.Zero,IntPtr.Zero,false,0x00000400|0x08000000,environment,working,ref startup,out info))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"REPAIR_CREATE_STANDARD_PROCESS");process=info.Process;thread=info.Thread;Pid=info.Pid;IntPtr child;RepairJournal.Need(OpenProcessToken(process,8,out child),"REPAIR_CHILD_TOKEN");try{TokenIdentity(child);}finally{CloseHandle(child);}long c,e,k,u;RepairJournal.Need(GetProcessTimes(process,out c,out e,out k,out u),"REPAIR_CHILD_CREATION");CreationTicks=DateTime.FromFileTimeUtc(c).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);
  }
  public int Wait(int milliseconds){RepairJournal.Need(process!=IntPtr.Zero&&milliseconds>0&&milliseconds<=300000,"REPAIR_WAIT_BOUND");RepairJournal.Need(WaitForSingleObject(process,(uint)milliseconds)==0,"REPAIR_INSTALLER_STILL_RUNNING");uint code;RepairJournal.Need(GetExitCodeProcess(process,out code),"REPAIR_INSTALLER_EXIT_UNOBSERVABLE");ReleaseImage();return unchecked((int)code);}
  public void ReleaseImage(){if(image!=null){image.Dispose();image=null;}}
  // Closing handles never kills the process. A missing durable exit stays unknown.
  public void Dispose(){ReleaseImage();if(environment!=IntPtr.Zero){Marshal.FreeHGlobal(environment);environment=IntPtr.Zero;}if(thread!=IntPtr.Zero){CloseHandle(thread);thread=IntPtr.Zero;}if(process!=IntPtr.Zero){CloseHandle(process);process=IntPtr.Zero;}if(token!=IntPtr.Zero){CloseHandle(token);token=IntPtr.Zero;}}
 }
}
