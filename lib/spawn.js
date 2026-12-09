"use strict";

/**
 * 子进程启动失败的判定（零依赖，方便单元测试）。
 *
 * 背景：Windows / 受限沙箱里偶发 spawn EPERM 或 EACCES。浏览器本身没问题
 * （同一条命令行在别的进程里能跑通），是当前进程拉起子进程的权限被宿主临时拒绝，
 * 重试一次通常就成功，不该直接让老师看到「PDF 生成失败」。
 *
 * 判定依据必须是 syscall 而不是 errno：Node 的 spawn 错误里 errno 是有限负数
 * （实测 EACCES 为 errno=-13, syscall="spawn …"，EPERM 为 errno=-1），
 * 老写法 `!Number.isFinite(e.errno)` 永远为 false，分支是死代码。
 * 只有 syscall 以 spawn 开头才是「拉进程被拒」；浏览器自己退出非 0 / 读取错误
 * 不属于这一类，不能重试。
 */
function isSpawnDeniedError(e) {
  if (!e) return false;
  if (e.code !== "EPERM" && e.code !== "EACCES") return false;
  return /^spawn/.test(String(e.syscall || ""));
}

module.exports = { isSpawnDeniedError };
