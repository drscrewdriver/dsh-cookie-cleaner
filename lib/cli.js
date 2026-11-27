#!/usr/bin/env node
/**
 * dsh-cookie-cleaner — 独立清理脚本（可在 npm 全局/任意 shell 下直接执行）。
 *
 * 为什么独立成脚本：cookie 库在客户端运行期间被 Chromium 独占（实测写入必须等退出），
 * 所以清理只能发生在「客户端已完全退出」的时刻——那时宿主插件根本不存在，
 * 执行体必须是这个包里的脚本。
 *
 * 包是 ESM（宿主装载与 npm bin 都走 ESM），core 只有一份实现，两边共用。
 * 输出语言：--lang > DSH_COOKIE_LANG/DSH_LANG > LC_ALL/LANG > 系统 locale > zh。
 */
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as core from './core.js';
import { LANGS, detectLang, normalize, translator } from './i18n.js';
import { offlineCheck } from './patch-guard.js';
import { renderPlanBlock } from './patch-model.js';
import { findOverrideRow, readPatchFile } from './patch-read.js';
import { cookieLiveText, patchReportText } from './report.js';
const HERE = path.dirname(fileURLToPath(import.meta.url));
function usage() {
    return `dsh-cookie-cleaner — 清理 DSH 客户端留在 cookie 库里的本地登录凭据（dsh-auth-*）

用法（务必先${core.exitInstruction()}）：
  dsh-cookie-cleaner                        查看现状：库在哪、多少条 dsh-auth-*、多少已过期
  dsh-cookie-cleaner --clean                删除回环域(127.0.0.1/localhost/[::1])下全部 dsh-auth-*
  dsh-cookie-cleaner --clean --expired-only 保守档：只删已过期的
  dsh-cookie-cleaner --clean --older-than=24 只删创建超过 24 小时的（可小数，如 0.5=30 分钟）
  dsh-cookie-cleaner --clean --dry-run      只看会删几条，不写盘
  dsh-cookie-cleaner --db=<完整路径>         手动指定 cookie 库（非默认安装/flatpak/snap 用）

库位置默认按平台惯例推导（也可用 DSH_USER_DATA / DSH_COOKIE_DB 覆盖）：
  Windows  %APPDATA%\\@deepseek-ai\\dsh-desktop\\Network\\Cookies
  macOS    ~/Library/Application Support/@deepseek-ai/dsh-desktop/Network/Cookies
  Linux    ~/.config/@deepseek-ai/dsh-desktop/Network/Cookies

其它：--no-backup 不产出 .bak 副本；--no-vacuum 不做 VACUUM 收缩；
      --lang <${LANGS.join('|')}> 指定输出语言（缺省跟随系统 locale）；--version 只报包名与版本

patch 体检（profile 的 cordis.patch.yml 结构，不碰 cookie 库）：
  dsh-cookie-cleaner patch [check]         离线体检：行在不在、name 对不对、值合不合法、home 层影子
  dsh-cookie-cleaner patch plan            输出可直接粘贴的覆盖行（目标值已就位）
  dsh-cookie-cleaner legacy                只读：报告旧版插件写进 profile 的 port 注入残留
  --profile <name>      体检哪个 profile（默认 desktop）
  --patch-file <路径>  直接指定 patch 文件（优先于 --profile）
  --target-days <N>     目标 cookie 绝对寿命（≥ 1，默认 1）

退出码：0 成功；1 失败（库被占用/无权限/没找到/参数非法/结构会失效）
`;
}
/** DSH home（与 patch-guard 同式，不重复一套平台规则）。 */
function dshHomeOf(env) {
    const explicit = String(env.DSH_HOME ?? '').trim();
    return explicit !== '' ? explicit : path.join(os.homedir(), '.dsh');
}
function parseArgs(argv) {
    const options = { clean: false, expiredOnly: false, olderThan: 0, dryRun: false, noBackup: false, noVacuum: false, db: '', lang: '', help: false, version: false, command: '', sub: 'check', profile: 'desktop', patchFile: '', targetDays: 1 };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--clean')
            options.clean = true;
        else if (arg === '--expired-only')
            options.expiredOnly = true;
        else if (arg === '--older-than')
            options.olderThan = Number(argv[++i]);
        else if (arg.startsWith('--older-than='))
            options.olderThan = Number(arg.slice('--older-than='.length));
        else if (arg === '--dry-run')
            options.dryRun = true;
        else if (arg === '--no-backup')
            options.noBackup = true;
        else if (arg === '--no-vacuum')
            options.noVacuum = true;
        else if (arg === '--help' || arg === '-h')
            options.help = true;
        else if (arg === '--version' || arg === '-v')
            options.version = true;
        else if (arg.startsWith('--db='))
            options.db = arg.slice('--db='.length);
        else if (arg === '--lang')
            options.lang = normalize(argv[++i] ?? '');
        else if (arg.startsWith('--lang='))
            options.lang = normalize(arg.slice('--lang='.length));
        else if (arg === '--profile')
            options.profile = String(argv[++i] ?? 'desktop');
        else if (arg.startsWith('--profile='))
            options.profile = arg.slice('--profile='.length);
        else if (arg === '--patch-file')
            options.patchFile = String(argv[++i] ?? '');
        else if (arg.startsWith('--patch-file='))
            options.patchFile = arg.slice('--patch-file='.length);
        else if (arg === '--target-days')
            options.targetDays = Number(argv[++i]);
        else if (arg.startsWith('--target-days='))
            options.targetDays = Number(arg.slice('--target-days='.length));
        else if (!arg.startsWith('-') && options.command === '' && !options.clean) {
            // 位置参数只认 `patch`（cookie 面保持无子命令的原样，不破坏 0.1.x 用法习惯）
            if (arg !== 'patch' && arg !== 'legacy') {
                process.stderr.write(`未知参数：${arg}\n\n${usage()}`);
                process.exitCode = 1;
                return undefined;
            }
            options.command = arg;
            const next = argv[i + 1];
            if (arg === 'patch' && (next === 'check' || next === 'plan')) {
                options.sub = next;
                i += 1;
            }
        }
        else {
            process.stderr.write(`未知参数：${arg}\n\n${usage()}`);
            process.exitCode = 1;
            return undefined;
        }
    }
    return options;
}
/** patch 子命令的离线路径：只读文件，**绝不写 profile**（写只属于面板/宿主命令）。 */
function runPatch(options) {
    const file = options.patchFile !== ''
        ? path.resolve(options.patchFile)
        : path.join(dshHomeOf(process.env), 'profiles', options.profile, 'cordis.patch.yml');
    if (!Number.isInteger(options.targetDays) || options.targetDays < 1) {
        process.stderr.write(`--target-days 必须是 ≥ 1 的整数，实际：${String(options.targetDays)}\n`);
        process.exitCode = 1;
        return;
    }
    const result = offlineCheck({ profileFile: file, targetDays: options.targetDays });
    if (options.sub === 'plan') {
        const parsed = readPatchFile(file).parsed;
        const conn = findOverrideRow(parsed, 'connection');
        process.stdout.write(renderPlanBlock({
            rowId: 'connection',
            inherited: {},
            current: conn?.config ?? { trustedHosts: [], maxRequestBodyBytes: 314572800 },
            targetDays: options.targetDays,
        }) + '\n');
        process.exitCode = parsed.ok ? 0 : 1;
        return;
    }
    process.stdout.write(patchReportText(result) + '\n');
    // 退出码黑名单：只有真读到且结构不是「会失效」的才算成功
    process.exitCode = result.level === 'fail' || result.level === 'skipped' ? 1 : 0;
}
/**
 * `legacy` 子命令：**只读**报告旧版插件写进 profile 的 port 注入残留。
 *
 * 为什么 CLI 只报不改：清理必须走 `configEditor.edit`（schema 校验 + 原子写 + HMR），
 * 那是宿主运行期的能力；离线进程直改 profile 会绕过校验，正是本插件一直避免的做法。
 * 所以离线只给"有/没有 + 原表达式 + 该怎么做"，写留给面板或命令面。
 */
function runLegacy(options) {
    const file = options.patchFile !== ''
        ? path.resolve(options.patchFile)
        : path.join(dshHomeOf(process.env), 'profiles', options.profile, 'cordis.patch.yml');
    const read = readPatchFile(file);
    if (read.exists !== true) {
        process.stdout.write(`patch 文件不存在：${file}\n`);
        process.exitCode = 1;
        return;
    }
    if (read.parsed.ok !== true) {
        process.stdout.write(`patch 文件解析失败（${read.parsed.reason}）：${file}\n`);
        process.exitCode = 1;
        return;
    }
    const row = findOverrideRow(read.parsed, 'webserver');
    const port = row?.config?.port;
    const hit = port !== null && port !== undefined && typeof port === 'object' && typeof port.__jsExpr === 'string'
        ? /^\s*ctx\.webStartup\.port\s*\?\?\s*(\+?\s*\d+)\s*$/.exec(port.__jsExpr)
        : null;
    if (hit === null) {
        process.stdout.write(`没有历史注入残留（${file}）\n`);
        return;
    }
    process.stdout.write(`发现历史注入残留：webserver.port = !!js ${port?.__jsExpr}\n`
        + `  这是旧版 dsh-cookie-cleaner 的「应用端口」动作写的（0.2.1 起该能力已删除）。\n`
        + `  现在生效的就是你钉的 ${hit[1].replace(/[+\s]/g, '')}，启动层传来的 --port 压不动它。\n`
        + `  清理：在面板「历史注入」处点清理（需宿主 0.2.2-rc.2+，官方已接管 cookie 清理），\n`
        + `  或手动删掉 ${file} 里那一行 port。\n`);
}
function main() {
    const options = parseArgs(process.argv.slice(2));
    if (options === undefined)
        return;
    const lang = options.lang || detectLang(process.env);
    core.setLang(lang);
    if (options.help) {
        process.stdout.write(usage());
        return;
    }
    if (options.version) {
        // 版本号只从包内 package.json 读：装机别名报的号必须与包体同号（V1 闸的运行态对拍）
        try {
            const pkg = JSON.parse(readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
            process.stdout.write(`${pkg.name}@${pkg.version}\n`);
        }
        catch (e) {
            process.stderr.write(`读不到 package.json：${String(e instanceof Error ? e.message : e)}\n`);
            process.exitCode = 1;
        }
        return;
    }
    const explicitPath = options.db ? path.resolve(options.db) : '';
    const env = process.env;
    if (options.command === 'patch') {
        runPatch(options);
        return;
    }
    if (options.command === 'legacy') {
        runLegacy(options);
        return;
    }
    try {
        if (!options.clean) {
            // CLI 不借句柄：它是独立进程，镜像名与桌面端不同（目标进程匹配不上），
            // 而且一个命令行工具不该去扫全机句柄表。要运行期水位就看面板。
            const stat = core.statCookies({ explicitPath, env });
            process.stdout.write(core.describeStat(stat) + '\n');
            // 占用折算单独一句：describeStat 保持「一句话」契约，但数字不能缺席（与面板同一函数同一句）。
            const live = cookieLiveText(stat);
            if (live !== undefined)
                process.stdout.write(live + '\n');
            const exit = core.exitInstruction();
            if (stat.reason === 'busy') {
                process.stdout.write(nextLine('nextCliRerun', { exit }) + '\n');
            }
            else if (stat.reason === 'permission') {
                process.stdout.write(nextLine('nextCliPermission', {}) + '\n');
            }
            else if (stat.reason === 'missing') {
                // 文件不存在时提“关客户端”是误引导，直接给 --db 形式
                process.stdout.write(msg('nextCliPermission', {}) + '\n');
            }
            else if (stat.verdict === 'warn') {
                process.stdout.write(nextLine('nextCliClean', { exit }) + '\n');
            }
            // 退出码用黑名单：只有「真读到内容」的档位才是 0。白名单写法会把新档误归成成功。
            const okReason = stat.reason === 'has-stale-entries' || stat.reason === 'nothing-to-clean' || stat.verdict === 'ok';
            process.exitCode = okReason ? 0 : 1;
            return;
        }
        if (!Number.isFinite(options.olderThan) || options.olderThan < 0) {
            process.stderr.write(`--older-than 必须是 ≥ 0 的小时数，实际：${String(options.olderThan)}\n`);
            process.exitCode = 1;
            return;
        }
        const result = core.cleanCookies({
            expiredOnly: options.expiredOnly,
            olderThanHours: options.olderThan,
            dryRun: options.dryRun,
            noBackup: options.noBackup,
            noVacuum: options.noVacuum,
            explicitPath,
            env,
        });
        if (result.ok === false) {
            process.stderr.write(result.message + '\n');
            process.exitCode = 1;
            return;
        }
        if (result.dryRun) {
            process.stdout.write(msg('dryRun', { count: result.wouldDelete, path: result.path }) + '\n' + msg('dryRunTail', {}) + '\n');
            return;
        }
        const scope = result.olderThanHours > 0
            ? msg('scopeOlderThan', { hours: result.olderThanHours })
            : result.expiredOnly ? msg('scopeExpired', {}) : msg('scopeAll', {});
        const lines = [
            msg('deleted', { count: result.deleted, scope }),
            msg('dbSize', { path: result.path, before: result.beforeBytes, after: result.afterBytes }),
        ];
        if (result.backup) {
            lines.push(msg('backup', { backup: result.backup }) + ((result.backupSidecars ?? []).length ? msg('backupWith', { sidecars: result.backupSidecars.join(', ') }) : ''));
            if ((result.skippedSidecars ?? []).length)
                lines.push(msg('backupWarn', { sidecars: result.skippedSidecars.join(', ') }));
        }
        else {
            lines.push(msg('backupSkipped', {}));
        }
        lines.push(msg('untouched', {}));
        process.stdout.write(lines.join('\n') + '\n');
    }
    catch (e) {
        const err = e;
        const busy = err && (err.code === 'cookie-busy' || err.code === 'cookie-permission');
        process.stderr.write((busy ? '' : msg('cleanFailed', {})) + (err && err.message ? err.message : String(e)) + '\n');
        process.exitCode = 1;
    }
}
/** 取当前语言的词条（core 内部也按同一语言出文案，保持一致）。 */
function msg(key, vars) {
    return translator(core.activeLang())(key, vars);
}
function nextLine(key, vars) {
    return msg(key, vars);
}
main();
