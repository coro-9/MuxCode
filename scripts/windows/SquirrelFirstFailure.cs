// Engineering diagnostics only. No vendor modification or installer authority.
using System;
using System.IO;
using System.ComponentModel;
using System.Runtime.ExceptionServices;
using System.Threading;

public sealed class MuxCodeFirstIoFailure : IDisposable {
    public sealed class Observation {
        public string Utc, ExceptionType, HResult, Operation, Method;
        public long AvailableDiskBytes, ManagedBytes;
        public int ThreadId;
        public bool IncludesWorkerThreads;
    }
    private readonly int threadId;
    private readonly string volume, operation;
    private readonly bool includeWorkerThreads;
    private int claimed;
    private volatile bool disposed;
    private readonly Action<Observation> publish;
    public Observation First { get; private set; }
    public MuxCodeFirstIoFailure(string destination, string label) : this(destination,label,false) {}
    // Process-wide observation is for a dedicated task-owned diagnostic host.
    // It observes in-process vendor workers, never a separate Squirrel child.
    public MuxCodeFirstIoFailure(string destination, string label, bool includeWorkers) : this(destination,label,includeWorkers,null) {}
    public MuxCodeFirstIoFailure(string destination, string label, bool includeWorkers, Action<Observation> firstObserved) {
        publish=firstObserved;
        if (!Path.IsPathRooted(destination)) throw new ArgumentException("Absolute destination required");
        if (String.IsNullOrEmpty(label) || label.Length > 128) throw new ArgumentException("Bounded operation label required");
        threadId=Thread.CurrentThread.ManagedThreadId; includeWorkerThreads=includeWorkers;
        volume=Path.GetPathRoot(Path.GetFullPath(destination)); operation=label;
        AppDomain.CurrentDomain.FirstChanceException += Observe;
    }
    private void Observe(object sender, FirstChanceExceptionEventArgs args) {
        // Default remains calling-thread-only. Opt-in spans this dedicated
        // process, including async vendor continuations. Record no messages,
        // filenames, package contents or stack text.
        if(disposed || (!includeWorkerThreads && Thread.CurrentThread.ManagedThreadId!=threadId)) return;
        Exception e=args.Exception;
        if(!(e is IOException) && !(e is UnauthorizedAccessException) && !(e is Win32Exception)) return;
        if(Interlocked.CompareExchange(ref claimed,1,0)!=0) return;
        try {
            var value=new Observation { Utc=DateTime.UtcNow.ToString("o"),ExceptionType=e.GetType().FullName,
                HResult="0x"+unchecked((uint)e.HResult).ToString("X8"),Operation=operation,ThreadId=Thread.CurrentThread.ManagedThreadId,IncludesWorkerThreads=includeWorkerThreads,
                Method=e.TargetSite==null?null:(e.TargetSite.DeclaringType==null?"<dynamic>":e.TargetSite.DeclaringType.FullName)+"."+e.TargetSite.Name,
                AvailableDiskBytes=-1,ManagedBytes=GC.GetTotalMemory(false) };
            // Set before context inspection so diagnostic faults cannot replace
            // the first observed exception or recurse into its own collection.
            First=value;
            try { value.AvailableDiskBytes=new DriveInfo(volume).AvailableFreeSpace; } catch { }
            if(publish!=null) { try { publish(value); } catch { /* Preserve original operation failure. */ } }
        } catch { /* Diagnostics must never mask or alter the original failure. */ }
        finally { if(First==null) Interlocked.Exchange(ref claimed,0); }
    }
    public void Dispose() {
        if(disposed) return; disposed=true;
        AppDomain.CurrentDomain.FirstChanceException -= Observe;
    }
}
