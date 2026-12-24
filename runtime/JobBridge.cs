using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

internal static class JobBridge
{
    private const uint JobObjectTerminate = 0x8;
    private const uint KillOnClose = 0x2000;
    private const uint CreateSuspended = 0x4;
    private const uint CreateNoWindow = 0x08000000;
    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private static readonly UIntPtr JobListAttribute = new UIntPtr(0x0002000d);
    private const uint StartUseStdHandles = 0x100;
    private const uint Synchronize = 0x100000;
    private const uint Infinite = 0xffffffff;

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public uint Size;
        public string Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public ushort Show, Reserved2Length;
        public IntPtr Reserved2, Stdin, Stdout, Stderr;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public StartupInfo Info;
        public IntPtr Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public uint Pid, Tid;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint length);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, UIntPtr attribute,
        IntPtr value, UIntPtr size, IntPtr previous, IntPtr returnSize);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string executable, StringBuilder line, IntPtr processAttributes,
        IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string cwd,
        ref StartupInfoEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForMultipleObjects(uint number, IntPtr[] handles, bool all, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(IntPtr source, IntPtr handle, IntPtr target,
        out IntPtr duplicate, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private static void Require(bool ok, string step)
    {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), step);
    }

    private static IntPtr InheritedStd(int kind)
    {
        var current = GetCurrentProcess();
        IntPtr result;
        Require(DuplicateHandle(current, GetStdHandle(kind), current, out result, 0, true, 2), "stdio");
        return result;
    }

    // Windows command-line quoting for one argv entry. The executable is also supplied to
    // CreateProcess explicitly, so argument text is never interpreted by a shell.
    private static string Quote(string arg)
    {
        var value = new StringBuilder().Append('"');
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"') value.Append('\\', backslashes + 1);
            value.Append('\\', backslashes).Append(c);
            backslashes = 0;
        }
        return value.Append('\\', backslashes * 2).Append('"').ToString();
    }

    private static string JobName(string marker)
    {
        Guid id;
        return Guid.TryParseExact(marker, "D", out id) ? @"Local\dsh-p5-bots-" + id.ToString("D") : null;
    }

    private static int Reap(string marker)
    {
        string name = JobName(marker);
        if (name == null) return 64;
        IntPtr job = OpenJobObject(JobObjectTerminate, false, name);
        if (job == IntPtr.Zero) return Marshal.GetLastWin32Error() == 2 ? 0 : 125;
        try { return TerminateJobObject(job, 125) ? 0 : 125; }
        finally { CloseHandle(job); }
    }

    private static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--reap") return Reap(args[1]);
        string jobName = null;
        if (args.Length >= 4 && args[0] == "--owned")
        {
            jobName = JobName(args[1]);
            if (jobName == null) return 64;
            Array.Copy(args, 2, args, 0, args.Length - 2);
            Array.Resize(ref args, args.Length - 2);
        }
        int ownerPid;
        if (args.Length < 2 || !int.TryParse(args[0], out ownerPid)) return 64;
        IntPtr owner = IntPtr.Zero, job = IntPtr.Zero;
        var startup = new StartupInfoEx();
        var child = new ProcessInfo();
        IntPtr jobValue = IntPtr.Zero;
        bool attributesInitialized = false;
        try
        {
            owner = OpenProcess(Synchronize, false, ownerPid);
            Require(owner != IntPtr.Zero, "open owner");
            job = CreateJobObject(IntPtr.Zero, jobName);
            int jobError = Marshal.GetLastWin32Error();
            if (job == IntPtr.Zero || jobError == 183) throw new Win32Exception(jobError, "create private job");
            var limits = new ExtendedLimits();
            limits.Basic.LimitFlags = KillOnClose;
            Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))),
                "set kill-on-close");

            startup.Info.Size = (uint)Marshal.SizeOf(typeof(StartupInfoEx));
            startup.Info.Flags = StartUseStdHandles;
            startup.Info.Stdin = InheritedStd(-10);
            startup.Info.Stdout = InheritedStd(-11);
            startup.Info.Stderr = InheritedStd(-12);
            UIntPtr size = UIntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            startup.Attributes = Marshal.AllocHGlobal(checked((int)size.ToUInt64()));
            attributesInitialized = InitializeProcThreadAttributeList(startup.Attributes, 1, 0, ref size);
            Require(attributesInitialized, "initialize process attributes");
            jobValue = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobValue, job);
            Require(UpdateProcThreadAttribute(startup.Attributes, 0, JobListAttribute,
                jobValue, new UIntPtr((uint)IntPtr.Size), IntPtr.Zero, IntPtr.Zero), "set process Job");
            var line = new StringBuilder(Quote(args[1]));
            for (int i = 2; i < args.Length; i++) line.Append(' ').Append(Quote(args[i]));

            // Join the Job as part of creation, then explicitly resume the initial thread.
            Require(CreateProcess(args[1], line, IntPtr.Zero, IntPtr.Zero, true,
                CreateSuspended | CreateNoWindow | ExtendedStartupInfoPresent,
                IntPtr.Zero, null, ref startup, out child), "create suspended child in Job");
            Console.Error.WriteLine("P5_JOB_CHILD=" + child.Pid);
            Require(ResumeThread(child.Thread) != Infinite, "resume child");
            uint exitCode;
            uint signalled = WaitForMultipleObjects(2, new[] { owner, child.Process }, false, Infinite);
            if (signalled == 0) return 0;
            Require(signalled == 1, "wait for owner or child");
            Require(GetExitCodeProcess(child.Process, out exitCode), "read exit code");
            return unchecked((int)exitCode);
        }
        catch (Win32Exception failure)
        {
            Console.Error.WriteLine("P5_JOB_ERROR=" + failure.Message + ":" + failure.NativeErrorCode);
            return 125;
        }
        finally
        {
            if (attributesInitialized) DeleteProcThreadAttributeList(startup.Attributes);
            if (startup.Attributes != IntPtr.Zero) Marshal.FreeHGlobal(startup.Attributes);
            if (jobValue != IntPtr.Zero) Marshal.FreeHGlobal(jobValue);
            foreach (IntPtr handle in new[] { job, child.Process, child.Thread, owner,
                startup.Info.Stdin, startup.Info.Stdout, startup.Info.Stderr })
                if (handle != IntPtr.Zero) CloseHandle(handle);
        }
    }
}
