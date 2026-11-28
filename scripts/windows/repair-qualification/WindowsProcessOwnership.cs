using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Principal;

namespace MuxCode.Campaign2Repair
{
    public sealed class OwnershipDecision : IDisposable
    {
        public readonly bool Allowed;
        public readonly int Pid, NativeErrorCode, RowCount;
        public readonly string Code, ApiStage;
        internal OwnershipDecision(bool allowed, int pid, string code, int error, int count, string stage = "NONE")
        { Allowed = allowed; Pid = pid; Code = code; NativeErrorCode = error; RowCount = count; ApiStage = stage; }
        private List<WindowsProcessOwnership.DirectLease> retained;
        internal void Retain(List<WindowsProcessOwnership.DirectLease> leases)
        {
            if (!Allowed || retained != null || leases == null) throw new InvalidOperationException("WTS_DECISION_LEASE_REFUSED");
            retained = leases;
        }
        public void Dispose()
        {
            if (retained != null)
            {
                foreach (WindowsProcessOwnership.DirectLease lease in retained) lease.Dispose();
                retained = null;
            }
        }
    }

    // WTS documents UserSid as the process PRIMARY access-token user SID.
    // This is two metadata snapshots, not a process-creation/lifetime lease.
    // The caller must authenticate and retain the donor's exact process handle.
    public static class WindowsProcessOwnership
    {
        private const int MaximumRows = 65536;
        private const int MaximumDirectHandles = 256;
        [StructLayout(LayoutKind.Sequential)]
        private struct NativeRow
        {
            internal uint SessionId, ProcessId;
            internal IntPtr ProcessName; // Opaque: never dereferenced or decoded.
            internal IntPtr UserSid;
        }
        [DllImport("wtsapi32.dll", EntryPoint = "WTSEnumerateProcessesW", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumerateWts(IntPtr server, uint reserved, uint version,
            out IntPtr rows, out uint count);
        [DllImport("wtsapi32.dll", ExactSpelling = true)]
        private static extern void WTSFreeMemory(IntPtr memory);
        [DllImport("psapi.dll", EntryPoint = "EnumProcesses", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumProcesses([Out] uint[] pids, uint bytes, out uint needed);
        [DllImport("advapi32.dll", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool IsValidSid(IntPtr sid);
        [DllImport("advapi32.dll", ExactSpelling = true)]
        private static extern uint GetLengthSid(IntPtr sid);

        [StructLayout(LayoutKind.Sequential)]
        private struct FileTime { internal uint Low, High; }
        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint pid);
        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        private static extern uint GetProcessId(IntPtr process);
        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetProcessTimes(IntPtr process, out FileTime creation, out FileTime exit, out FileTime kernel, out FileTime user);
        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr buffer, uint bytes, out uint returned);
        [DllImport("kernel32.dll", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr handle);

        internal sealed class Row
        {
            internal readonly int Pid;
            internal readonly string Sid;
            internal readonly int SidStatus; // 0 valid, 1 NULL, 2 malformed.
            internal Row(int pid, string sid, int status) { Pid = pid; Sid = sid; SidStatus = status; }
            internal readonly string Failure, ApiStage;
            internal readonly int Error;
            internal readonly ulong DirectCreation;
            internal Row(int pid, string sid, ulong creation, string failure, string stage, int error)
            { Pid = pid; Sid = sid; SidStatus = failure == null ? 0 : 1; DirectCreation = creation; Failure = failure; ApiStage = stage; Error = error; }
        }
        internal sealed class Snapshot
        {
            internal readonly Row[] Rows;
            internal readonly string Failure;
            internal readonly int Error;
            internal Snapshot(Row[] rows, string failure, int error) { Rows = rows; Failure = failure; Error = error; }
        }
        internal sealed class LiveSet
        {
            internal readonly int[] Pids;
            internal readonly string Failure;
            internal readonly int Error;
            internal LiveSet(int[] pids, string failure, int error) { Pids = pids; Failure = failure; Error = error; }
        }
        private static OwnershipDecision Refuse(string code, int pid, int count, int error)
        { return new OwnershipDecision(false, pid, code, error, count); }
        private static bool CanonicalSid(string sid)
        {
            try { return sid != null && sid.Length <= 184 && new SecurityIdentifier(sid).Value == sid; }
            catch (ArgumentException) { return false; }
        }
        private static bool DirectIdentity(IntPtr process, int pid, ulong expectedCreation,
            out ulong creation, out string stage, out int error)
        {
            creation = 0; error = 0; stage = "PROCESS_ID";
            uint actual = GetProcessId(process);
            if (actual == 0) { error = Marshal.GetLastWin32Error(); return false; }
            if (actual != (uint)pid) return false;
            stage = "PROCESS_TIMES";
            FileTime created, ignoredExit, ignoredKernel, ignoredUser;
            if (!GetProcessTimes(process, out created, out ignoredExit, out ignoredKernel, out ignoredUser))
            { error = Marshal.GetLastWin32Error(); return false; }
            creation = ((ulong)created.High << 32) | created.Low;
            if (creation == 0 || (expectedCreation != 0 && creation != expectedCreation)) return false;
            stage = "PROCESS_EXIT_CODE";
            uint exitCode;
            if (!GetExitCodeProcess(process, out exitCode)) { error = Marshal.GetLastWin32Error(); return false; }
            // 259 is only a supplemental guard. It is NOT proof of life or a real
            // installer exit result; independent final PID coverage is also required.
            // The undefined live-process exit FILETIME above is deliberately ignored.
            if (exitCode != 259) return false;
            stage = "NONE";
            return true;
        }
        internal static bool ParseTokenUser(IntPtr buffer, uint returned, out string sid)
        {
            sid = null;
            if (IntPtr.Size != 8 || buffer == IntPtr.Zero || returned < 24 || returned > 4096) return false;
            long start = buffer.ToInt64();
            if (start <= 0 || start > Int64.MaxValue - returned) return false;
            IntPtr pointer = Marshal.ReadIntPtr(buffer);
            long offset = pointer.ToInt64() - start;
            // TOKEN_USER begins with the 16-byte x64 SID_AND_ATTRIBUTES.
            if (offset < 16 || offset > returned - 8) return false;
            if (Marshal.ReadByte(pointer, 0) != 1 || Marshal.ReadByte(pointer, 1) > 15) return false;
            int length = 8 + 4 * Marshal.ReadByte(pointer, 1);
            if (length > returned - offset || !IsValidSid(pointer) || GetLengthSid(pointer) != (uint)length) return false;
            byte[] bytes = new byte[length];
            Marshal.Copy(pointer, bytes, 0, length);
            try { sid = new SecurityIdentifier(bytes, 0).Value; return CanonicalSid(sid); }
            catch (ArgumentException) { return false; }
        }
        private static bool DirectTokenUser(IntPtr process, out string sid, out string stage, out int error)
        {
            sid = null; stage = "OPEN_TOKEN"; error = 0;
            IntPtr token = IntPtr.Zero, buffer = IntPtr.Zero;
            try
            {
                if (!OpenProcessToken(process, 0x0008, out token)) { error = Marshal.GetLastWin32Error(); return false; }
                if (token == IntPtr.Zero) return false;
                stage = "TOKEN_USER_SIZE";
                uint required;
                bool sized = GetTokenInformation(token, 1, IntPtr.Zero, 0, out required);
                int sizeError = Marshal.GetLastWin32Error();
                if (sized || sizeError != 122) { error = sized ? 0 : sizeError; return false; }
                if (required < 24 || required > 4096) return false;
                buffer = Marshal.AllocHGlobal(checked((int)required));
                stage = "TOKEN_USER";
                uint returned;
                if (!GetTokenInformation(token, 1, buffer, required, out returned)) { error = Marshal.GetLastWin32Error(); return false; }
                if (returned > required) return false;
                stage = "SID_VALIDATE";
                if (!ParseTokenUser(buffer, returned, out sid)) return false;
                stage = "NONE";
                return true;
            }
            finally
            {
                if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
                if (token != IntPtr.Zero) CloseHandle(token);
            }
        }
        internal sealed class DirectLease : IDisposable
        {
            private IntPtr process;
            internal readonly int Pid;
            internal readonly ulong Creation;
            internal readonly string Sid;
            internal DirectLease(IntPtr value, int pid, ulong creation, string sid)
            { process = value; Pid = pid; Creation = creation; Sid = sid; }
            internal OwnershipDecision Validate(int rowCount)
            {
                ulong creation; string stage, sid; int error;
                if (process == IntPtr.Zero) return new OwnershipDecision(false, Pid, "WTS_DIRECT_HANDLE_CLOSED", 0, rowCount, "PROCESS_ID");
                if (!DirectIdentity(process, Pid, Creation, out creation, out stage, out error))
                    return new OwnershipDecision(false, Pid, "WTS_DIRECT_IDENTITY_REFUSED", error, rowCount, stage);
                if (!DirectTokenUser(process, out sid, out stage, out error))
                    return new OwnershipDecision(false, Pid, "WTS_DIRECT_TOKEN_REFUSED", error, rowCount, stage);
                if (sid != Sid) return new OwnershipDecision(false, Pid, "WTS_DIRECT_OWNER_CHANGED", 0, rowCount, "SID_VALIDATE");
                if (!DirectIdentity(process, Pid, Creation, out creation, out stage, out error))
                    return new OwnershipDecision(false, Pid, "WTS_DIRECT_IDENTITY_REFUSED", error, rowCount, stage);
                return new OwnershipDecision(true, 0, "WTS_DIRECT_IDENTITY_VALID", 0, rowCount);
            }
            public void Dispose() { if (process != IntPtr.Zero) { CloseHandle(process); process = IntPtr.Zero; } }
        }
        internal static Row ResolveNull(int pid, List<DirectLease> leases)
        {
            if (pid <= 4 || leases == null || leases.Count >= MaximumDirectHandles)
                return new Row(pid, null, 0, "WTS_DIRECT_INPUT_OR_CAP", "OPEN_PROCESS", 0);
            IntPtr process = OpenProcess(0x1000, false, (uint)pid);
            if (process == IntPtr.Zero)
                return new Row(pid, null, 0, "WTS_DIRECT_PROCESS_OPEN", "OPEN_PROCESS", Marshal.GetLastWin32Error());
            try
            {
                ulong creation; string stage, sid; int error;
                if (!DirectIdentity(process, pid, 0, out creation, out stage, out error))
                    return new Row(pid, null, 0, "WTS_DIRECT_IDENTITY_REFUSED", stage, error);
                if (!DirectTokenUser(process, out sid, out stage, out error))
                    return new Row(pid, null, creation, "WTS_DIRECT_TOKEN_REFUSED", stage, error);
                var lease = new DirectLease(process, pid, creation, sid);
                leases.Add(lease);
                process = IntPtr.Zero; // The complete snapshot decision now owns the handle.
                OwnershipDecision checkedIdentity = lease.Validate(0);
                if (!checkedIdentity.Allowed)
                    return new Row(pid, null, creation, checkedIdentity.Code, checkedIdentity.ApiStage, checkedIdentity.NativeErrorCode);
                return new Row(pid, sid, creation, null, "NONE", 0);
            }
            finally { if (process != IntPtr.Zero) CloseHandle(process); }
        }
        private static Row ReadSid(int pid, IntPtr sid)
        {
            if (sid == IntPtr.Zero) return new Row(pid, null, 1);
            // Only a pointer returned by successful local WTS enumeration reaches here.
            // SID revision/count bound every subsequent copy to at most 68 bytes.
            if (Marshal.ReadByte(sid, 0) != 1 || Marshal.ReadByte(sid, 1) > 15)
                return new Row(pid, null, 2);
            int length = 8 + 4 * Marshal.ReadByte(sid, 1);
            if (!IsValidSid(sid) || GetLengthSid(sid) != (uint)length)
                return new Row(pid, null, 2);
            byte[] bytes = new byte[length];
            Marshal.Copy(sid, bytes, 0, length);
            try { return new Row(pid, new SecurityIdentifier(bytes, 0).Value, 0); }
            catch (ArgumentException) { return new Row(pid, null, 2); }
        }
        internal static Snapshot CaptureWts() { return CaptureWts(null); }
        private static Snapshot CaptureWts(List<DirectLease> directHandles)
        {
            IntPtr memory = IntPtr.Zero;
            uint count = 0;
            try
            {
                if (IntPtr.Size != 8 || Marshal.SizeOf(typeof(NativeRow)) != 24 ||
                    Marshal.OffsetOf(typeof(NativeRow), "UserSid").ToInt32() != 16)
                    return new Snapshot(null, "WTS_LAYOUT_REFUSED", 0);
                if (!EnumerateWts(IntPtr.Zero, 0, 1, out memory, out count))
                    return new Snapshot(null, "WTS_ENUMERATION_FAILED", Marshal.GetLastWin32Error());
                if (memory == IntPtr.Zero || count == 0 || count > MaximumRows ||
                    memory.ToInt64() <= 0 || memory.ToInt64() > Int64.MaxValue - ((long)count * 24))
                    return new Snapshot(null, "WTS_BUFFER_REFUSED", 0);
                Row[] rows = new Row[(int)count];
                HashSet<int> seen = new HashSet<int>();
                for (int index = 0; index < rows.Length; ++index)
                {
                    NativeRow native = (NativeRow)Marshal.PtrToStructure(IntPtr.Add(memory, checked(index * 24)), typeof(NativeRow));
                    if (native.ProcessId > Int32.MaxValue)
                        return new Snapshot(null, "WTS_PID_REFUSED", 0);
                    int pid = (int)native.ProcessId;
                    if (!seen.Add(pid)) return new Snapshot(null, "WTS_DUPLICATE_PID", 0);
                    rows[index] = (pid == 0 || pid == 4) ? new Row(pid, null, 1) :
                        (native.UserSid == IntPtr.Zero && directHandles != null ? ResolveNull(pid, directHandles) : ReadSid(pid, native.UserSid));
                }
                return new Snapshot(rows, null, 0);
            }
            finally { if (memory != IntPtr.Zero) WTSFreeMemory(memory); }
        }
        internal static LiveSet CaptureLive()
        {
            uint[] values = new uint[MaximumRows];
            uint needed;
            if (!EnumProcesses(values, checked((uint)values.Length * 4), out needed))
                return new LiveSet(null, "PROCESS_ENUMERATION_FAILED", Marshal.GetLastWin32Error());
            if (needed == 0 || needed % 4 != 0 || needed >= values.Length * 4)
                return new LiveSet(null, "PROCESS_ENUMERATION_CAP", 0);
            int[] pids = new int[needed / 4];
            HashSet<int> seen = new HashSet<int>();
            for (int index = 0; index < pids.Length; ++index)
            {
                if (values[index] > Int32.MaxValue || !seen.Add((int)values[index]))
                    return new LiveSet(null, "PROCESS_ENUMERATION_PID", 0);
                pids[index] = (int)values[index];
            }
            return new LiveSet(pids, null, 0);
        }
        // Internal pure comparison for focused tests; production Check has no injection seam.
        internal static OwnershipDecision Evaluate(string qaSid, int donor, LiveSet before,
            Snapshot first, Snapshot second, LiveSet after)
        {
            int count = second != null && second.Rows != null ? second.Rows.Length : 0;
            if (!CanonicalSid(qaSid) || donor <= 4) return Refuse("WTS_INPUT_REFUSED", donor, count, 0);
            if (before == null || after == null || first == null || second == null)
                return Refuse("WTS_SNAPSHOT_MISSING", 0, count, 0);
            if (before.Failure != null) return Refuse(before.Failure, 0, count, before.Error);
            if (first.Failure != null) return Refuse(first.Failure, 0, count, first.Error);
            if (second.Failure != null) return Refuse(second.Failure, 0, count, second.Error);
            if (after.Failure != null) return Refuse(after.Failure, 0, count, after.Error);
            if (before.Pids == null || after.Pids == null || first.Rows == null || second.Rows == null ||
                before.Pids.Length == 0 || after.Pids.Length == 0 || first.Rows.Length == 0 || second.Rows.Length == 0 ||
                before.Pids.Length > MaximumRows || after.Pids.Length > MaximumRows ||
                first.Rows.Length > MaximumRows || second.Rows.Length > MaximumRows)
                return Refuse("WTS_SNAPSHOT_SHAPE", 0, count, 0);
            var earlier = new HashSet<int>();
            var later = new HashSet<int>();
            foreach (int pid in before.Pids)
                if (pid < 0 || !earlier.Add(pid)) return Refuse("PROCESS_ENUMERATION_PID", pid, count, 0);
            foreach (int pid in after.Pids)
                if (pid < 0 || !later.Add(pid)) return Refuse("PROCESS_ENUMERATION_PID", pid, count, 0);
            var a = new Dictionary<int, Row>();
            var b = new Dictionary<int, Row>();
            foreach (Row row in first.Rows)
            {
                if (row == null || row.Pid < 0 || a.ContainsKey(row.Pid)) return Refuse("WTS_DUPLICATE_PID", 0, count, 0);
                a.Add(row.Pid, row);
            }
            foreach (Row row in second.Rows)
            {
                if (row == null || row.Pid < 0 || b.ContainsKey(row.Pid)) return Refuse("WTS_DUPLICATE_PID", 0, count, 0);
                b.Add(row.Pid, row);
            }
            if (!earlier.Contains(donor) || !later.Contains(donor)) return Refuse("WTS_DONOR_MISSING", donor, count, 0);
            foreach (int pid in after.Pids)
            {
                if (pid == 0 || pid == 4) continue;
                if (!earlier.Contains(pid)) return Refuse("WTS_NEW_LIVE_PID", pid, count, 0);
                Row one, two;
                if (!a.TryGetValue(pid, out one) || !b.TryGetValue(pid, out two))
                    return Refuse("WTS_MISSING_LIVE_PID", pid, count, 0);
                if (one.Failure != null) return new OwnershipDecision(false, pid, one.Failure, one.Error, count, one.ApiStage);
                if (two.Failure != null) return new OwnershipDecision(false, pid, two.Failure, two.Error, count, two.ApiStage);
                if (one.DirectCreation != 0 && two.DirectCreation != 0 && one.DirectCreation != two.DirectCreation)
                    return new OwnershipDecision(false, pid, "WTS_DIRECT_CREATION_CHANGED", 0, count, "PROCESS_TIMES");
                if (one.SidStatus == 1 || two.SidStatus == 1) return Refuse("WTS_LIVE_SID_NULL", pid, count, 0);
                if (one.SidStatus != 0 || two.SidStatus != 0 || !CanonicalSid(one.Sid) || !CanonicalSid(two.Sid))
                    return Refuse("WTS_LIVE_SID_INVALID", pid, count, 0);
                if (!String.Equals(one.Sid, two.Sid, StringComparison.Ordinal))
                    return Refuse("WTS_LIVE_OWNER_CHANGED", pid, count, 0);
                if (pid == donor)
                {
                    if (two.Sid != qaSid) return Refuse("WTS_DONOR_OWNER_REFUSED", pid, count, 0);
                }
                else if (two.Sid == qaSid) return Refuse("WTS_OTHER_QA_PROCESS", pid, count, 0);
            }
            // Rows absent from the final independent PID set are exited and grant no exclusion.
            return new OwnershipDecision(true, 0, "WTS_OWNERSHIP_QUIESCENT", 0, count);
        }
        public static OwnershipDecision Check(string qaSid, int heldDonorPid)
        {
            if (!CanonicalSid(qaSid) || heldDonorPid <= 4) return Refuse("WTS_INPUT_REFUSED", heldDonorPid, 0, 0);
            var handles = new List<DirectLease>();
            try
            {
                LiveSet before = CaptureLive();
                Snapshot first = CaptureWts(handles);
                Snapshot second = CaptureWts(handles);
                LiveSet after = CaptureLive();
                OwnershipDecision decision = Evaluate(qaSid, heldDonorPid, before, first, second, after);
                if (!decision.Allowed) return decision;
                decision = ValidateDirectHandles(handles, after, decision.RowCount);
                if (!decision.Allowed) return decision;
                // Hold all resolved process objects through a fresh final independent
                // PID coverage check and through the final identity/token recheck.
                LiveSet final = CaptureLive();
                decision = Evaluate(qaSid, heldDonorPid, before, first, second, final);
                if (!decision.Allowed) return decision;
                OwnershipDecision guard = ValidateDirectHandles(handles, final, decision.RowCount);
                if (!guard.Allowed) return guard;
                // The caller uses this decision through its post-check donor Guard,
                // then Dispose releases the exact fallback process objects.
                decision.Retain(handles);
                handles = null;
                return decision;
            }
            catch (Exception) { return Refuse("WTS_QUERY_EXCEPTION", 0, 0, 0); }
            finally { if (handles != null) foreach (DirectLease lease in handles) lease.Dispose(); }
        }
        private static OwnershipDecision ValidateDirectHandles(List<DirectLease> handles, LiveSet live, int count)
        {
            if (live == null || live.Failure != null || live.Pids == null)
                return new OwnershipDecision(false, 0, "WTS_DIRECT_COVERAGE_REFUSED", 0, count, "LIVE_COVERAGE");
            var present = new HashSet<int>(live.Pids);
            foreach (DirectLease lease in handles)
            {
                // Exited/nonlive metadata cannot authorize a current process. It is
                // ignored only after the independent final set establishes absence.
                if (!present.Contains(lease.Pid)) continue;
                OwnershipDecision checkedIdentity = lease.Validate(count);
                if (!checkedIdentity.Allowed) return checkedIdentity;
            }
            return new OwnershipDecision(true, 0, "WTS_DIRECT_HANDLES_VALID", 0, count);
        }
    }
}
