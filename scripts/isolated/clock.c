/* 只把日曆時間平移 ISOLATED_CLOCK 秒；計時器及等待函數不受影響。僅供隔離驗證使用。 */
#define _GNU_SOURCE
#include <stdlib.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
static long shift(void) { static int ready; static long value; if (!ready) { const char *text = getenv("ISOLATED_CLOCK"); value = text ? atol(text) : 0; ready = 1; } return value; }
int clock_gettime(clockid_t id, struct timespec *out) { int code = syscall(SYS_clock_gettime, id, out); if (!code && (id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE)) out->tv_sec += shift(); return code; }
int gettimeofday(struct timeval *restrict out, void *restrict zone) { struct timespec now; (void) zone; if (clock_gettime(CLOCK_REALTIME, &now)) return -1; out->tv_sec = now.tv_sec; out->tv_usec = now.tv_nsec / 1000; return 0; }
time_t time(time_t *out) { struct timespec now; clock_gettime(CLOCK_REALTIME, &now); if (out) *out = now.tv_sec; return now.tv_sec; }
