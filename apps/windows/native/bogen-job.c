/*
 * bogen-job.exe: runs one program inside a Windows Job Object that Bogen owns, so that the program and everything it
 * starts end together, also when whoever started Bogen's tree crashes or is killed.
 *
 *   bogen-job.exe --parent <pid> -- <absolute program path> [arguments...]
 *
 * What it does (https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects):
 *   1. Opens the parent process <pid> for SYNCHRONIZE and checks that it started before this helper, so a reused pid
 *      of an unrelated, younger program is never taken for the parent.
 *   2. Creates an unnamed job with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (and DIE_ON_UNHANDLED_EXCEPTION). Breakaway is
 *      not allowed: neither JOB_OBJECT_LIMIT_BREAKAWAY_OK nor SILENT_BREAKAWAY_OK is set, so every process started in
 *      the tree is in the job, `detached` or not. The job handle is not inheritable; only this helper holds it.
 *   3. Starts the program suspended with exactly its standard handles inherited (PROC_THREAD_ATTRIBUTE_HANDLE_LIST),
 *      the helper's own environment (credentials and settings pass through unchanged), assigns it to the job, and
 *      resumes it. No shell is involved: the program path is given to CreateProcessW as lpApplicationName and the
 *      arguments are quoted for the MSVC/CommandLineToArgvW rules.
 *   4. Waits for the program or the parent. When the program ends, the helper exits with its exit code; when the
 *      parent ends first, the helper ends the job. Either way, closing the job handle on exit ends anything left in
 *      it. If this helper itself is killed (Task Manager, TerminateProcess), the system closes its handle, and the
 *      job's KILL_ON_JOB_CLOSE ends the whole tree.
 *
 * Nothing is ever ended by name or by port. Exit codes of its own: 120 usage, 121 parent gone, 122 job, 123 start.
 *
 * Build (MSVC):  cl /nologo /W4 /WX /O2 /GS /guard:cf bogen-job.c /link /guard:cf /DYNAMICBASE /NXCOMPAT kernel32.lib shell32.lib
 * Build (MinGW, structural check only): x86_64-w64-mingw32-gcc -municode -O2 -Wall -Wextra -Werror bogen-job.c -o bogen-job.exe -lshell32
 */

#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define EXIT_USAGE 120
#define EXIT_PARENT 121
#define EXIT_JOB 122
#define EXIT_START 123

static void say(const wchar_t *what, DWORD error) {
  /* stderr is the caller's pipe (backend.log, the agent run's error text). */
  fwprintf(stderr, L"bogen-job: %ls (Windows error %lu)\n", what, (unsigned long)error);
  fflush(stderr);
}

/* Appends `arg` to `out` quoted so that CommandLineToArgvW and the MSVC CRT read it back unchanged. */
static size_t quote_arg(const wchar_t *arg, wchar_t *out) {
  size_t n = 0;
  int needs = arg[0] == L'\0' || wcspbrk(arg, L" \t\n\v\"") != NULL;
  if (!needs) {
    size_t len = wcslen(arg);
    if (out) memcpy(out, arg, len * sizeof(wchar_t));
    return len;
  }
  if (out) out[n] = L'"';
  n++;
  for (const wchar_t *p = arg;; p++) {
    size_t slashes = 0;
    while (*p == L'\\') {
      p++;
      slashes++;
    }
    if (*p == L'\0') {
      /* Double the trailing backslashes: the closing quote must not be escaped. */
      for (size_t i = 0; i < slashes * 2; i++) {
        if (out) out[n] = L'\\';
        n++;
      }
      break;
    }
    if (*p == L'"') {
      for (size_t i = 0; i < slashes * 2 + 1; i++) {
        if (out) out[n] = L'\\';
        n++;
      }
    } else {
      for (size_t i = 0; i < slashes; i++) {
        if (out) out[n] = L'\\';
        n++;
      }
    }
    if (out) out[n] = *p;
    n++;
  }
  if (out) out[n] = L'"';
  n++;
  return n;
}

/* The command line for argv[from..argc): program first, then each argument, space separated, NUL terminated. */
static wchar_t *command_line(int argc, wchar_t **argv, int from) {
  size_t total = 1;
  for (int i = from; i < argc; i++) total += quote_arg(argv[i], NULL) + 1;
  if (total > 32767) return NULL; /* CreateProcessW's limit. */
  wchar_t *line = (wchar_t *)calloc(total, sizeof(wchar_t));
  if (!line) return NULL;
  size_t at = 0;
  for (int i = from; i < argc; i++) {
    if (i > from) line[at++] = L' ';
    at += quote_arg(argv[i], line + at);
  }
  line[at] = L'\0';
  return line;
}

static int is_absolute(const wchar_t *path) {
  /* C:\... or \\server\share\... ; no relative path, no bare name looked up on PATH or in the current folder. */
  if (((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) && path[1] == L':' && path[2] == L'\\') return 1;
  return path[0] == L'\\' && path[1] == L'\\' && path[2] != L'\0' && path[2] != L'?' && path[2] != L'.';
}

static ULONGLONG created_at(HANDLE process) {
  FILETIME created, exited, kernel, user;
  if (!GetProcessTimes(process, &created, &exited, &kernel, &user)) return 0;
  return ((ULONGLONG)created.dwHighDateTime << 32) | created.dwLowDateTime;
}

static void add_handle(HANDLE *list, DWORD *count, HANDLE h) {
  if (h == NULL || h == INVALID_HANDLE_VALUE) return;
  for (DWORD i = 0; i < *count; i++)
    if (list[i] == h) return; /* The handle list must not repeat a handle. */
  /* Only an inheritable handle can be passed on; make sure the standard handles are. */
  if (!SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) return;
  list[(*count)++] = h;
}

int wmain(void) {
  int argc = 0;
  wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (!argv || argc < 5 || wcscmp(argv[1], L"--parent") != 0 || wcscmp(argv[3], L"--") != 0) {
    fwprintf(stderr, L"usage: bogen-job.exe --parent <pid> -- <absolute program> [arguments...]\n");
    return EXIT_USAGE;
  }
  wchar_t *end = NULL;
  unsigned long parent_pid = wcstoul(argv[2], &end, 10);
  if (!end || *end != L'\0' || parent_pid <= 4 || parent_pid > 0xFFFFFFFFul) {
    fwprintf(stderr, L"bogen-job: --parent needs a process id\n");
    return EXIT_USAGE;
  }
  const wchar_t *program = argv[4];
  if (!is_absolute(program)) {
    fwprintf(stderr, L"bogen-job: the program must be an absolute path\n");
    return EXIT_USAGE;
  }

  HANDLE parent = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)parent_pid);
  if (!parent) {
    say(L"the parent process is gone", GetLastError());
    return EXIT_PARENT;
  }
  ULONGLONG parent_start = created_at(parent);
  ULONGLONG own_start = created_at(GetCurrentProcess());
  if (!parent_start || !own_start || parent_start > own_start || WaitForSingleObject(parent, 0) == WAIT_OBJECT_0) {
    say(L"the parent process is gone or is not the one that started this helper", 0);
    return EXIT_PARENT;
  }

  HANDLE job = CreateJobObjectW(NULL, NULL);
  if (!job) {
    say(L"could not create a job object", GetLastError());
    return EXIT_JOB;
  }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
  ZeroMemory(&limits, sizeof limits);
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits)) {
    say(L"could not set the job's limits", GetLastError());
    return EXIT_JOB;
  }

  wchar_t *line = command_line(argc, argv, 4);
  if (!line) {
    say(L"the command line is too long", ERROR_BUFFER_OVERFLOW);
    return EXIT_START;
  }

  HANDLE inherit[3];
  DWORD inherit_count = 0;
  STARTUPINFOEXW si;
  ZeroMemory(&si, sizeof si);
  si.StartupInfo.cb = sizeof si;
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  si.StartupInfo.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  si.StartupInfo.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  add_handle(inherit, &inherit_count, si.StartupInfo.hStdInput);
  add_handle(inherit, &inherit_count, si.StartupInfo.hStdOutput);
  add_handle(inherit, &inherit_count, si.StartupInfo.hStdError);

  SIZE_T attr_size = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &attr_size);
  si.lpAttributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, attr_size);
  if (!si.lpAttributeList || !InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &attr_size)) {
    say(L"could not prepare the process attributes", GetLastError());
    return EXIT_START;
  }
  if (inherit_count && !UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherit, inherit_count * sizeof(HANDLE), NULL, NULL)) {
    say(L"could not limit the inherited handles", GetLastError());
    return EXIT_START;
  }

  PROCESS_INFORMATION pi;
  ZeroMemory(&pi, sizeof pi);
  /* Suspended: it runs no instruction, and so starts no child, before it is in the job. No CREATE_BREAKAWAY_FROM_JOB. */
  DWORD flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
  if (!CreateProcessW(program, line, NULL, NULL, inherit_count ? TRUE : FALSE, flags, NULL, NULL, &si.StartupInfo, &pi)) {
    DWORD error = GetLastError();
    say(L"could not start the program", error);
    return EXIT_START;
  }
  DeleteProcThreadAttributeList(si.lpAttributeList);
  free(line);

  if (!AssignProcessToJobObject(job, pi.hProcess)) {
    say(L"could not put the program in the job; it is ended", GetLastError());
    TerminateProcess(pi.hProcess, EXIT_JOB);
    return EXIT_JOB;
  }
  if (ResumeThread(pi.hThread) == (DWORD)-1) {
    say(L"could not resume the program; it is ended", GetLastError());
    TerminateJobObject(job, EXIT_START);
    return EXIT_START;
  }
  CloseHandle(pi.hThread);

  HANDLE wait[2] = {pi.hProcess, parent};
  DWORD which = WaitForMultipleObjects(2, wait, FALSE, INFINITE);
  DWORD code = 1;
  if (which == WAIT_OBJECT_0) {
    if (!GetExitCodeProcess(pi.hProcess, &code)) code = 1;
  } else {
    /* The parent is gone (or the wait failed): the tree goes with it. */
    say(L"the parent process ended; ending the program and everything it started", 0);
    code = EXIT_PARENT;
  }
  /* Ends whatever the program left in the job; closing the handle on exit would do the same (KILL_ON_JOB_CLOSE). */
  TerminateJobObject(job, code);
  CloseHandle(job);
  LocalFree(argv);
  return (int)code;
}
