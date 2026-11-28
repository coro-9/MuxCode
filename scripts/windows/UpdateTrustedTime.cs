// Reviewed-contract adapter candidate. Never consults local UTC or an HTTP Date header.
// Every sample is a fresh nonce-bound RFC3161 signature; no cached anchor survives a call.
using System;using System.IO;using System.Linq;using System.Collections.Generic;using System.ComponentModel;using System.Runtime.InteropServices;using System.Security.Cryptography;using System.Security.Cryptography.X509Certificates;
namespace MuxCode.UpdateTrust {
 public sealed class AuthenticatedTime {
  public readonly long Earliest,Latest,AccuracyMicroseconds,RoundTripMilliseconds;
  public readonly ulong ObservedInterrupt;public readonly string SignerSha256,RootSha256,Policy;
  readonly byte[] token,challenge,nonce;
  public byte[] Token{get{return (byte[])token.Clone();}}
  public byte[] Challenge{get{return (byte[])challenge.Clone();}}
  public byte[] Nonce{get{return (byte[])nonce.Clone();}}
  internal AuthenticatedTime(long earliest,long latest,ulong observed,string signer,string root,string policy,byte[] tokenBytes,byte[] challengeBytes,byte[] nonceBytes,long accuracy,long roundTrip){Earliest=earliest;Latest=latest;ObservedInterrupt=observed;SignerSha256=signer;RootSha256=root;Policy=policy;token=(byte[])tokenBytes.Clone();challenge=(byte[])challengeBytes.Clone();nonce=(byte[])nonceBytes.Clone();AccuracyMicroseconds=accuracy;RoundTripMilliseconds=roundTrip;}
  public long LatestNow(){ulong now=Rfc3161Clock.InterruptNow();if(now<ObservedInterrupt)throw new InvalidOperationException("TIME_BOOT_OR_COUNTER_CHANGE");long elapsed=checked((long)((now-ObservedInterrupt+9999)/10000));if(elapsed>15000)throw new InvalidOperationException("TIME_SAMPLE_EXPIRED");return checked(Latest+elapsed);}
 }
 public static class Rfc3161Clock {
  const string Url="http://timestamp.globalsign.com/tsa/r6advanced1",HashOid="2.16.840.1.101.3.4.2.1",TimestampEku="1.3.6.1.5.5.7.3.8";
  // DER SHA-256 obtained from GlobalSign's official Timestamping Root R45 and documented fingerprint.
  // This is a new candidate trust selection for independent review, never an automatic fallback.
  public const string RootPin="2bcbbfd66282c680491c8cd7735fdbbab7a8079b127bec60c535976834399af7";
  // Windows may construct the documented cross-signed route to GlobalSign R6.
  public const string CrossRootPin="2cabeafe37d06ca22aba7391c0033d25982952c453647349763a3ab5ad6ccf69";
  public const string PolicyPin="1.3.6.1.4.1.4146.2.3.2.2";
  // GlobalSign TPS v1.1 sections 5.1/5.2 bind this exact R45 policy to <=1 second UTC error.
  // RFC3161 section 2.4.2 explicitly permits the named policy to specify omitted accuracy.
  // No generic absent-accuracy default: both this policy and the independent root must validate.
  [StructLayout(LayoutKind.Sequential)]struct Blob{public uint Size;public IntPtr Data;}
  [StructLayout(LayoutKind.Sequential)]struct Algorithm{public IntPtr Oid;public Blob Parameters;}
  [StructLayout(LayoutKind.Sequential)]struct Parameters{public IntPtr Policy;[MarshalAs(UnmanagedType.Bool)]public bool RequestCerts;public Blob Nonce;public uint ExtensionCount;public IntPtr Extensions;}
  [StructLayout(LayoutKind.Sequential)]struct Context{public uint Size;public IntPtr Encoded,Info;}
  [StructLayout(LayoutKind.Sequential)]struct Info{public uint Version;public IntPtr Policy;public Algorithm Hash;public Blob Message,Serial;public System.Runtime.InteropServices.ComTypes.FILETIME Time;public IntPtr Accuracy;[MarshalAs(UnmanagedType.Bool)]public bool Ordered;public Blob Nonce,Tsa;public uint Extensions;public IntPtr ExtensionArray;}
  [StructLayout(LayoutKind.Sequential)]struct Accuracy{public uint Seconds,Millis,Micros;}
  [DllImport("crypt32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CryptRetrieveTimeStamp(string url,uint flags,uint timeout,[MarshalAs(UnmanagedType.LPStr)]string hash,ref Parameters p,byte[] data,uint size,out IntPtr context,out IntPtr signer,out IntPtr store);
  [DllImport("crypt32.dll",SetLastError=true)]static extern bool CryptVerifyTimeStampSignature(byte[] encoded,uint length,byte[] data,uint size,IntPtr extra,out IntPtr context,out IntPtr signer,out IntPtr store);
  [DllImport("crypt32.dll")]static extern void CryptMemFree(IntPtr p);
  [DllImport("crypt32.dll")]static extern bool CertFreeCertificateContext(IntPtr p);
  [DllImport("crypt32.dll")]static extern bool CertCloseStore(IntPtr store,uint flags);
  [DllImport("crypt32.dll")]static extern IntPtr CertEnumCertificatesInStore(IntPtr store,IntPtr previous);
  [DllImport("api-ms-win-core-realtime-l1-1-1.dll")]static extern void QueryInterruptTimePrecise(out ulong value);
  public static ulong InterruptNow(){ulong n;QueryInterruptTimePrecise(out n);return n;}
  static void Need(bool value,string error){if(!value)throw new InvalidOperationException(error);}
  static byte[] Bytes(Blob b,int cap){Need(b.Size>0&&b.Size<=cap&&b.Data!=IntPtr.Zero,"TIME_BLOB");byte[] a=new byte[b.Size];Marshal.Copy(b.Data,a,0,a.Length);return a;}
  static string Sha(byte[] b){using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant();}
  static byte[] ShaBytes(byte[] b){using(var h=SHA256.Create())return h.ComputeHash(b);}
  static void Free(IntPtr c,IntPtr s,IntPtr st){if(c!=IntPtr.Zero)CryptMemFree(c);if(s!=IntPtr.Zero)CertFreeCertificateContext(s);if(st!=IntPtr.Zero)CertCloseStore(st,0);}
  static AuthenticatedTime Decode(IntPtr context,IntPtr signer,IntPtr store,byte[] data,byte[] nonce,ulong start,ulong end){
   Need(context!=IntPtr.Zero&&signer!=IntPtr.Zero&&store!=IntPtr.Zero,"TIME_CONTEXT");Need(end>=start,"TIME_COUNTER_REGRESSION");long elapsed=checked((long)((end-start+9999)/10000));Need(elapsed<=15000,"TIME_TIMEOUT");
   var c=(Context)Marshal.PtrToStructure(context,typeof(Context));Need(c.Info!=IntPtr.Zero&&c.Size>0&&c.Size<=65536,"TIME_CONTEXT_BOUNDS");var i=(Info)Marshal.PtrToStructure(c.Info,typeof(Info));
   Need(i.Version==1&&Marshal.PtrToStringAnsi(i.Hash.Oid)==HashOid&&i.Extensions==0,"TIME_SCHEMA");Need(Bytes(i.Nonce,64).SequenceEqual(nonce),"TIME_NONCE");Need(Bytes(i.Message,32).SequenceEqual(ShaBytes(data)),"TIME_MESSAGE");Need(Marshal.PtrToStringAnsi(i.Policy)==PolicyPin,"TIME_POLICY_PIN");
   var accuracy=i.Accuracy==IntPtr.Zero?new Accuracy{Seconds=1}:(Accuracy)Marshal.PtrToStructure(i.Accuracy,typeof(Accuracy));Need(accuracy.Millis<1000&&accuracy.Micros<1000&&accuracy.Seconds<=30,"TIME_ACCURACY");long micros=Math.Max(1000000,checked((long)accuracy.Seconds*1000000+accuracy.Millis*1000+accuracy.Micros));
   long ft=((long)(uint)i.Time.dwHighDateTime<<32)|(uint)i.Time.dwLowDateTime;var utc=DateTime.FromFileTimeUtc(ft);long unix=checked((utc.Ticks-621355968000000000L)/10000);long deviation=(micros+999)/1000;
   var extras=new List<X509Certificate2>();try{IntPtr next=IntPtr.Zero;while((next=CertEnumCertificatesInStore(store,next))!=IntPtr.Zero){Need(extras.Count<16,"TIME_CERT_CAP");extras.Add(new X509Certificate2(next));}
    using(var cert=new X509Certificate2(signer))using(var chain=new X509Chain(true)){
     var eku=cert.Extensions.OfType<X509EnhancedKeyUsageExtension>().ToArray();Need(eku.Length==1&&eku[0].Critical&&eku[0].EnhancedKeyUsages.Count==1&&eku[0].EnhancedKeyUsages[0].Value==TimestampEku,"TIME_SIGNER_EKU");
     chain.ChainPolicy.ApplicationPolicy.Add(new Oid(TimestampEku));chain.ChainPolicy.RevocationMode=X509RevocationMode.Online;chain.ChainPolicy.RevocationFlag=X509RevocationFlag.ExcludeRoot;chain.ChainPolicy.VerificationFlags=X509VerificationFlags.NoFlag;chain.ChainPolicy.VerificationTime=utc;chain.ChainPolicy.UrlRetrievalTimeout=TimeSpan.FromSeconds(5);chain.ChainPolicy.ExtraStore.AddRange(extras.ToArray());
     Need(chain.Build(cert),"TIME_CHAIN_OR_REVOCATION");Need(chain.ChainElements.Count>=2&&chain.ChainElements.Count<=6,"TIME_CHAIN_LENGTH");string root=Sha(chain.ChainElements[chain.ChainElements.Count-1].Certificate.RawData);Need(root==RootPin||root==CrossRootPin,"TIME_ROOT_PIN");
     ulong finished=InterruptNow();Need(finished>=start,"TIME_COUNTER_REGRESSION");elapsed=checked((long)((finished-start+9999)/10000));Need(elapsed<=15000&&checked(2*deviation+elapsed)<=60000,"TIME_UNCERTAINTY");var token=new byte[c.Size];Marshal.Copy(c.Encoded,token,0,token.Length);
     var cms=new System.Security.Cryptography.Pkcs.SignedCms();cms.Decode(token);Need(cms.SignerInfos.Count==1,"TIME_SIGNER_COUNT");string digest=cms.SignerInfos[0].DigestAlgorithm.Value;Need(digest=="2.16.840.1.101.3.4.2.1"||digest=="2.16.840.1.101.3.4.2.2"||digest=="2.16.840.1.101.3.4.2.3","TIME_SIGNATURE_DIGEST");cms.CheckSignature(true);finished=InterruptNow();Need(finished>=start,"TIME_COUNTER_REGRESSION");elapsed=checked((long)((finished-start+9999)/10000));Need(elapsed<=15000&&checked(2*deviation+elapsed)<=60000,"TIME_UNCERTAINTY");
     return new AuthenticatedTime(checked(unix-deviation),checked(unix+deviation+elapsed),finished,Sha(cert.RawData),root,Marshal.PtrToStringAnsi(i.Policy),token,data,nonce,micros,elapsed);
    }
   }finally{foreach(var cert in extras)cert.Dispose();}
  }
  public static AuthenticatedTime Read(){byte[] data=new byte[48],nonce=new byte[32];using(var r=RandomNumberGenerator.Create()){r.GetBytes(data);r.GetBytes(nonce);}nonce[31]=(byte)((nonce[31]&0x7f)|0x40);var pin=GCHandle.Alloc(nonce,GCHandleType.Pinned);IntPtr c=IntPtr.Zero,s=IntPtr.Zero,store=IntPtr.Zero;
   try{var p=new Parameters{RequestCerts=true,Nonce=new Blob{Size=(uint)nonce.Length,Data=pin.AddrOfPinnedObject()}};ulong start=InterruptNow();if(!CryptRetrieveTimeStamp(Url,0x20020,10000,HashOid,ref p,data,(uint)data.Length,out c,out s,out store))throw new Win32Exception(Marshal.GetLastWin32Error(),"SIGNED_TIME_RETRIEVAL_REFUSED");return Decode(c,s,store,data,nonce,start,InterruptNow());}finally{Free(c,s,store);pin.Free();}}
  // Verification-only entry point for bounded saved synthetic evidence. It never issues a fresh time sample.
  public static bool VerifyRecordedToken(byte[] token,byte[] data){if(token==null||token.Length>65536||data==null||data.Length!=48)return false;IntPtr c=IntPtr.Zero,s=IntPtr.Zero,store=IntPtr.Zero;try{return CryptVerifyTimeStampSignature(token,(uint)token.Length,data,(uint)data.Length,IntPtr.Zero,out c,out s,out store);}finally{Free(c,s,store);}}
 }
}
