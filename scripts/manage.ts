import { installNetwork } from './install-network.js';
import { installSummary } from './install-summary.js';
import { installError, installSourceWarning, type InstallProgress } from './install-error.js';
import { withEnvironmentProxy } from './environment-proxy.js';
import { managementError } from './management-error.js';
import { collectAccount } from './account-prompt.js';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { createServer } from 'node:net';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  renameSync,
  lstatSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadHostConfig, applicationRoot } from '../apps/server/platform/config.js';
import { initializeStudio } from '../packages/core/knowledge/studio-schema.js';
import { openDatabase } from '../packages/core/db.js';
import { assertRoot } from '../packages/core/indexing/reconcile.js';
import { KnowledgeError } from '../packages/core/knowledge/errors.js';
import {
  acquireInstance,
  readInstance,
  activeDatabaseProcesses,
} from '../apps/server/platform/instance.js';
import { releaseInfo } from '../apps/server/platform/release.js';
import {
  systemctl,
  unitName,
  serviceActive,
  assertServiceOwnership,
  assertManagedDatabaseOwnership,
  writeService,
  withQuiesced,
  waitHealthy,
  healthURL,
} from '../apps/server/platform/service.js';
import { createPlatformBackup, restorePlatformBackup } from '../apps/server/platform/backups.js';
import {
  managementLock,
  updatePlatform,
  rollbackPlatform,
  UpgradeSourceUnavailableError,
  UPGRADE_SOURCE_UNAVAILABLE_EXIT,
} from '../apps/server/platform/updates.js';
import { platformSettings } from '../apps/server/platform/settings.js';
import { prepareFeatureSettings } from '../packages/core/feature-settings.js';
import { rmSync } from 'node:fs';
import { privateFile } from '../packages/core/agent/config.js';
import { prepareUninstallPurge } from '../apps/server/platform/uninstall-purge.js';
import Database from 'better-sqlite3';
import { assertDistributionOutsideKnowledge } from '../apps/server/platform/distribution.js';
import {
  boundProfile,
  resolveProfileFile,
  bindInstallationProfile,
} from '../apps/server/platform/profile.js';
import {
  loadDownloadProxy,
  rememberDownloadProxy,
} from '../apps/server/platform/download-proxy.js';

const args = process.argv.slice(2);
// Bare version flags are queries. The update command still takes --version <target>.
const versionQuery = args.length === 1 && (args[0] === '-v' || args[0] === '--version');
const { values, positionals } = parseArgs({
  args: versionQuery ? ['version'] : args,
  allowPositionals: true,
  options: {
    profile: { type: 'string' },
    'data-root': { type: 'string' },
    origin: { type: 'string' },
    port: { type: 'string' },
    host: { type: 'string' },
    'allow-root': { type: 'string', multiple: true },
    'no-service': { type: 'boolean', default: false },
    destination: { type: 'string' },
    source: { type: 'string' },
    version: { type: 'string' },
    'knowledge-root': { type: 'string' },
    'key-file': { type: 'string' },
    'service-name': { type: 'string' },
    'install-root': { type: 'string' },
    'auth-secret-file': { type: 'string' },
    'github-repository': { type: 'string' },
    'github-token-file': { type: 'string' },
    help: { type: 'boolean' },
    purge: { type: 'boolean', default: false },
  },
});
const command = positionals[0] || 'status';
if (values.purge && command !== 'uninstall') throw Error('--purge 仅用于 uninstall');
let profileFile: string;
function rememberProxy() {
  try {
    rememberDownloadProxy(profileFile);
  } catch {
    console.error(
      '无法记住下载代理；新启动的服务可能无法使用本次代理。请检查代理配置文件权限，并在重试安装或更新时继续设置 HTTP_PROXY / HTTPS_PROXY。',
    );
  }
}
function atomicJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
function configureDistribution(profile: Record<string, any>) {
  if (!values['github-repository'] && !values['github-token-file']) return false;
  if (
    !values['github-repository'] ||
    !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(values['github-repository'])
  )
    throw Error('GitHub 分发需要有效仓库名');
  if (
    profile.distribution &&
    profile.distribution.repository.toLowerCase() !== values['github-repository'].toLowerCase()
  )
    throw Error('拒绝改变现有 GitHub 分发仓库');
  const tokenFile = values['github-token-file'] ? resolve(values['github-token-file']) : undefined;
  if (tokenFile)
    try {
      if (
        lstatSync(tokenFile).uid !== process.getuid?.() ||
        !/^[A-Za-z0-9_-]{20,4096}$/.test(privateFile(tokenFile, 8192).trim())
      )
        throw Error();
    } catch {
      throw Error('GitHub 下载凭据不可用或权限不正确');
    }
  const distribution = {
    repository: values['github-repository'],
    ...(tokenFile ? { tokenFile } : {}),
  };
  const roots = [profile.knowledgeRoot, process.env.KNOWLEDGE_ROOT].filter(Boolean) as string[];
  if (profile.dataRoot && existsSync(join(profile.dataRoot, 'app.sqlite'))) {
    const db = new Database(join(profile.dataRoot, 'app.sqlite'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      if (
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='platform_settings'")
          .get()
      ) {
        const binding = db
          .prepare('SELECT knowledge_root FROM platform_settings WHERE id=1')
          .get() as any;
        if (binding?.knowledge_root) roots.push(binding.knowledge_root);
      }
      if (
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='index_meta'").get()
      ) {
        const identity = db
          .prepare("SELECT value FROM index_meta WHERE key='root_identity'")
          .get() as any;
        if (identity) {
          const path = JSON.parse(identity.value).path;
          if (typeof path !== 'string') throw Error('INVALID_ROOT_IDENTITY');
          roots.push(path);
        }
      }
    } finally {
      db.close();
    }
  }
  for (const root of roots) assertDistributionOutsideKnowledge({ distribution }, root);
  profile.distribution = distribution;
  return true;
}
async function promptAccount(reset = false) {
  if (!process.stdin.isTTY)
    throw new Error(
      reset
        ? '请在本机交互终端运行密码重置并输入新密码。'
        : '账号初始化需要本机终端。请在能够输入用户名及隐藏密码的终端重跑原安装命令。',
    );
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, next) {
      if (!muted) process.stdout.write(chunk);
      next();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const password = async (prompt: string) => {
    process.stdout.write(prompt);
    muted = true;
    try {
      return await rl.question('');
    } finally {
      muted = false;
      process.stdout.write('\n');
    }
  };
  try {
    return await collectAccount(
      {
        username: () => rl.question('初始用户名（3–30 个字母、数字、点或下划线）：'),
        password,
        report: (message) => process.stdout.write(message + '\n'),
      },
      reset,
    );
  } finally {
    rl.close();
  }
}
async function availablePort(host: string, port: number) {
  const probe = createServer();
  await new Promise<void>((yes, no) => {
    probe.once('error', no);
    probe.listen(port, host, () => probe.close(() => yes()));
  });
}
async function install() {
  const progress: InstallProgress = { step: '定位实例配置' };
  try {
    const explicit = values.profile || process.env.DOOKNOW_PROFILE;
    if (explicit) progress.profileFile = resolve(explicit);
    profileFile = resolveProfileFile(values.profile, process.env, {
      installRoot: values['install-root'],
      allowCreate: true,
    });
    progress.profileFile = profileFile;
    await initializeInstallation(progress);
  } catch (error) {
    throw installError(error, progress);
  }
}

async function initializeInstallation(progress: InstallProgress) {
  const stage = (step: string, hint?: string) => Object.assign(progress, { step, hint });
  stage('读取实例配置');
  const existing = existsSync(profileFile)
    ? JSON.parse(readFileSync(profileFile, 'utf8'))
    : undefined;
  if (
    existing !== undefined &&
    (!existing || typeof existing !== 'object' || Array.isArray(existing))
  )
    throw new Error('配置文件必须是 JSON 对象，请核对配置或恢复有效备份。');

  stage('核对实例目录与网络设置');
  const requestedInstallRoot = values['install-root'] || process.env.DOOKNOW_INSTALL_ROOT;
  if (
    existing?.installRoot &&
    requestedInstallRoot &&
    resolve(existing.installRoot) !== resolve(requestedInstallRoot)
  )
    throw new Error('此配置已属于另一安装目录；独立安装请使用新的 --profile');
  const rootOwner = requestedInstallRoot && boundProfile(requestedInstallRoot);
  if (rootOwner && rootOwner !== profileFile)
    throw new Error('此安装目录已绑定另一配置；独立安装请使用新的安装目录');
  const profile = existing || {
    dataRoot: resolve(
      values['data-root'] ||
        join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'doo-know/data'),
    ),
    secretFile: resolve(
      values['auth-secret-file'] || join(dirname(profileFile), 'secrets/auth.key'),
    ),
    ...(requestedInstallRoot ? { installRoot: resolve(requestedInstallRoot) } : {}),
    serviceName: values['service-name'] || 'doo-know.service',
    serviceManaged: !values['no-service'],
    ...installNetwork(values).config,
    allowedKnowledgeBases: values['allow-root'] || [homedir()],
  };
  if (
    existing &&
    values['data-root'] &&
    resolve(values['data-root']) !== resolve(existing.dataRoot)
  )
    throw new Error('拒绝改变现有数据目录；独立安装请使用新的 --profile');
  const installRootChanged = !!existing && !existing.installRoot && !!requestedInstallRoot;
  if (installRootChanged) profile.installRoot = resolve(requestedInstallRoot!);
  if (typeof profile.dataRoot === 'string') progress.dataRoot = profile.dataRoot;
  stage('检查认证密钥', '请核对配置指定的密钥文件是否存在且为当前用户可读的私有文件。');
  if (!existsSync(profile.secretFile)) {
    if (existsSync(join(profile.dataRoot, 'app.sqlite')))
      throw new Error('已有数据库的认证密钥缺失。请从此实例的备份恢复原密钥。');
    mkdirSync(dirname(profile.secretFile), { recursive: true, mode: 0o700 });
    writeFileSync(profile.secretFile, randomBytes(48).toString('base64url'), {
      mode: 0o600,
      flag: 'wx',
    });
  }
  stage('保存并验证实例配置', '请核对实例文件权限，以及监听地址、端口和主访问地址。');
  const distributionChanged = configureDistribution(profile);
  if (!existing || distributionChanged || installRootChanged) atomicJson(profileFile, profile);
  const config = effectiveConfig();
  progress.config = config;
  progress.dataRoot = config.dataRoot;
  stage('检查监听地址及端口');
  const instance = readInstance(config.dataRoot);
  if (!instance) await availablePort(config.host!, config.port!);
  let serviceName: string | undefined;
  if (!values['no-service']) {
    stage(
      '连接 systemd 用户服务管理器',
      '请在安装用户的正常登录会话中运行。仅需前台运行时，使用 DOOKNOW_NO_SERVICE=1 重跑安装。',
    );
    serviceName = unitName(config);
    systemctl(['show-environment']);
    progress.serviceName = serviceName;
  }
  stage('打开或初始化数据库');
  const db = openDatabase(config.dataRoot);
  let hasOwner = false;
  try {
    hasOwner =
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='user'").get() &&
      !!db.prepare('SELECT id FROM user LIMIT 1').get();
    if (
      !hasOwner &&
      (db.prepare('SELECT 1 FROM notes LIMIT 1').get() ||
        db.prepare("SELECT 1 FROM index_meta WHERE key='root_identity'").get())
    )
      throw new Error('已有知识库数据但账号缺失，请恢复原账号');
  } finally {
    db.close();
  }
  if (!hasOwner) {
    stage('创建初始账号');
    const input = await promptAccount();
    const { initializeOwner } = await import('../apps/server/auth.js');
    await initializeOwner(config, input.username, input.password);
    console.log('初始账号已创建。');
  } else console.log('账号已存在，保留原有账号、密钥与配置。');
  // The first service process must see the same download environment as the installer.
  rememberProxy();
  let sourceUnavailable = false;
  if (serviceName) {
    stage(
      '写入并注册用户服务',
      '请核对服务文件的权限和归属。独立安装可用 DOOKNOW_SERVICE_NAME 指定新服务名。',
    );
    writeService(config, applicationRoot(), process.execPath);
    stage('启用用户服务');
    systemctl(['enable', serviceName]);
    stage(instance ? '重启现有用户服务' : '启动用户服务');
    progress.serviceStarted = true;
    systemctl([instance ? 'restart' : 'start', serviceName]);
    stage('等待服务健康检查');
    const health = await waitHealthy(config, releaseInfo().version, {
      allowUnavailableSource: true,
    });
    sourceUnavailable = health.phase === 'source_unavailable';
    stage('保存用户服务配置');
    if (existing)
      atomicJson(profileFile, {
        ...existing,
        serviceManaged: true,
        serviceName,
        ...(config.installRoot ? { installRoot: config.installRoot } : {}),
      });
    let linger = 'unknown';
    try {
      linger = execFileSync(
        'loginctl',
        ['show-user', String(process.getuid!()), '--property=Linger', '--value'],
        { encoding: 'utf8' },
      ).trim();
    } catch {}
    if (linger !== 'yes') console.log('用户服务已启用；无人登录时常驻需管理员启用 linger。');
  }
  stage('记录安装目录归属');
  if (config.installRoot) bindInstallationProfile(config.installRoot, profileFile);
  console.log(installSummary(config, sourceUnavailable));
  if (sourceUnavailable) console.warn(installSourceWarning(config));
}
function effectiveConfig() {
  return loadHostConfig({
    profileFile,
    ...(values['data-root'] ? { dataRoot: resolve(values['data-root']) } : {}),
    ...(values['service-name'] ? { serviceName: values['service-name'] } : {}),
    ...(values['install-root'] || process.env.DOOKNOW_INSTALL_ROOT
      ? { installRoot: resolve(values['install-root'] || process.env.DOOKNOW_INSTALL_ROOT!) }
      : {}),
    ...(values['no-service'] ? { serviceManaged: false } : {}),
  });
}
async function main() {
  if (values.help) {
    console.log(
      'dooknow install | start | stop | restart | status | doctor | update | rollback | backup | restore | reset-password | uninstall\n版本：dooknow -v | --version | version\n备份：backup --destination <文件> [--key-file <私钥文件>]\n恢复到空目录：restore --source <备份> --key-file <私钥文件> --profile <新配置> --data-root <空目录> --knowledge-root <空目录>\n更新：update [--source <受控发行源>] [--version <版本>]\n卸载：uninstall [--purge]；--purge 清理旧版独立安装包、检索依赖、模型、缓存及向量索引，保留原文、数据库、配置、密钥和备份',
    );
    return;
  }
  if (command === 'version') {
    console.log(releaseInfo().version);
    return;
  }
  if (command === 'install') return install();
  profileFile = resolveProfileFile(values.profile, process.env, {
    installRoot: values['install-root'],
    allowCreate: command === 'restore' && !!values.profile,
  });
  if (command === 'restore') {
    if (!values.source || !values['key-file'] || !values['data-root'] || !values.profile)
      throw Error('恢复需要 --source、--key-file、--data-root 和新的 --profile');
    const result = await restorePlatformBackup({
      source: values.source,
      keyFile: values['key-file'],
      target: {
        dataRoot: values['data-root'],
        knowledgeRoot: values['knowledge-root'],
        profileFile,
      },
      origin: values.origin,
    });
    console.log(JSON.stringify(result, null, 2));
    console.log(
      '已恢复到新目录；旧会话、分享及远程授权已撤销。运行 install 接管此配置后按需启用 Git 和 MCP。',
    );
    return;
  }
  if (command === 'update' && (values['github-repository'] || values['github-token-file'])) {
    const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
    if (configureDistribution(profile)) atomicJson(profileFile, profile);
  }
  const config = effectiveConfig(),
    version = releaseInfo().version;
  if (command === 'serve') {
    const release = acquireInstance(config, version);
    let app: Awaited<ReturnType<typeof import('../apps/server/app.js').createApp>> | undefined;
    try {
      const { createApp } = await import('../apps/server/app.js');
      app = await createApp(config);
      await app.listen({ host: config.host, port: config.port });
    } catch (e) {
      await app?.close();
      release();
      throw e;
    }
    console.log(`DooKnow ${version}: ${config.origin}`);
    let closing = false;
    for (const signal of ['SIGINT', 'SIGTERM'] as const)
      process.once(signal, async () => {
        if (closing) return;
        closing = true;
        try {
          await app!.close();
          release();
          process.exit(0);
        } catch {
          process.exit(1);
        }
      });
    return;
  }
  if (['self-check', 'migrate'].includes(command)) {
    if (command === 'self-check' && !values['data-root']) throw Error('自检必须使用独立数据库副本');
    if (
      command === 'migrate' &&
      (readInstance(config.dataRoot) || activeDatabaseProcesses(config.dataRoot).length)
    )
      throw Error('迁移前必须停止所有数据进程');
    const db = openDatabase(config.dataRoot);
    try {
      const { createAuth } = await import('../apps/server/auth.js');
      await createAuth(config, db);
      let source = config.knowledgeRoot;
      try {
        const knowledge = platformSettings(config, db).configured();
        if (command === 'self-check' && knowledge) {
          source = knowledge.knowledgeRoot;
          assertRoot(knowledge, db);
        }
      } catch (error) {
        if (
          command === 'self-check' &&
          source &&
          error instanceof KnowledgeError &&
          error.code === 'SOURCE_UNAVAILABLE'
        )
          throw new UpgradeSourceUnavailableError(source);
        throw error;
      }
      prepareFeatureSettings(db);
      initializeStudio(db);
      if (
        db.pragma('integrity_check', { simple: true }) !== 'ok' ||
        (db.pragma('foreign_key_check') as any[]).length
      )
        throw Error('数据库一致性检查失败');
      if (command === 'migrate' && config.installRoot)
        bindInstallationProfile(config.installRoot, profileFile);
      if (command === 'migrate') rememberProxy();
      console.log(
        JSON.stringify({
          version,
          databaseCompatibility: releaseInfo().databaseCompatibility,
          check: 'ok',
        }),
      );
    } finally {
      db.close();
    }
    return;
  }
  if (['start', 'stop', 'restart'].includes(command)) {
    assertServiceOwnership(config);
    const instance = readInstance(config.dataRoot);
    if (instance && instance.profile_file !== profileFile) throw Error('服务属于另一配置');
    systemctl([command, unitName(config)]);
    if (command !== 'stop') await waitHealthy(config, version);
    return;
  }
  if (command === 'update') {
    const result = await updatePlatform(config, { source: values.source, version: values.version });
    rememberProxy();
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'rollback') {
    console.log(JSON.stringify(await rollbackPlatform(config), null, 2));
    return;
  }
  if (command === 'backup') {
    if (!values.destination) throw Error('备份需要 --destination <文件>');
    const result = await managementLock(config, async () => {
      assertManagedDatabaseOwnership(config);
      const db = new Database(join(config.dataRoot, 'app.sqlite'), { fileMustExist: true });
      try {
        if ((db.prepare('SELECT active FROM maintenance WHERE id=1').get() as any).active)
          throw Error('工作区已处于维护状态，请先核对未完成操作');
      } finally {
        db.close();
      }
      // Use the same exclusive workspace gate and WAL snapshot as online exports.
      // A cancelled CLI must not leave the managed service stopped or maintained.
      return createPlatformBackup(config, {
        destination: values.destination!,
        keyFile: values['key-file'],
      });
    });
    console.log(JSON.stringify(result, null, 2));
    console.log('恢复私钥须另行受控保存；备份不包含该私钥。');
    return;
  }
  if (command === 'reset-password') {
    const input = await promptAccount(true);
    const { resetOwnerPassword } = await import('../apps/server/auth.js');
    await managementLock(config, () =>
      withQuiesced(config, () => resetOwnerPassword(config, input.password)),
    );
    console.log('密码已重置，旧会话及远程授权已撤销。');
    return;
  }
  if (command === 'uninstall') {
    await managementLock(config, async () => {
      const purge = values.purge ? prepareUninstallPurge(config) : undefined;
      let unit = join(
        process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
        'systemd/user',
        unitName(config),
      );
      const ownsUnit = existsSync(unit);
      if (ownsUnit) unit = assertServiceOwnership(config);
      const instance = readInstance(config.dataRoot);
      if (instance && instance.profile_file !== profileFile) throw Error('数据库属于另一配置');
      if (activeDatabaseProcesses(config.dataRoot).some((p) => p.pid !== instance?.pid))
        throw Error('请先停止独立的数据进程再卸载');
      if (instance && !ownsUnit) throw Error('请先正常停止前台应用再卸载');
      if (ownsUnit) {
        if (instance || serviceActive(config)) systemctl(['stop', unitName(config)]);
      }
      purge?.();
      if (ownsUnit) {
        systemctl(['disable', unitName(config)]);
        if (existsSync(unit)) unlinkSync(unit);
        systemctl(['daemon-reload']);
      }
      if (config.installRoot) {
        rmSync(join(config.installRoot, 'current'), { force: true });
        rmSync(join(config.installRoot, 'releases'), { recursive: true, force: true });
      }
      const launcher = join(
        process.env.DOOKNOW_BIN_DIR || join(homedir(), '.local/bin'),
        'dooknow',
      );
      if (existsSync(launcher) && config.installRoot) {
        const lines = readFileSync(launcher, 'utf8').split(/\r?\n/),
          id = createHash('sha256').update(config.installRoot).digest('hex');
        const legacySafe =
          /^[A-Za-z0-9_./@+-]+$/.test(config.installRoot) &&
          lines.some(
            (line) =>
              line === 'export DOOKNOW_INSTALL_ROOT=' + config.installRoot ||
              line === 'DOOKNOW_INSTALL_ROOT=' + config.installRoot,
          );
        if (lines.includes('# DooKnow install: ' + id) || legacySafe) unlinkSync(launcher);
      }
    });
    console.log(values.purge
      ? '已卸载程序与用户服务，并清理旧版独立安装包、检索依赖、模型、缓存及向量索引；知识库原文、数据库、配置、密钥及备份均已保留。'
      : '已卸载程序与用户服务；知识库、数据、模型、配置及备份均已保留。');
    return;
  }
  if (command === 'status' || command === 'doctor') {
    let health: any = { status: 'unreachable' };
    try {
      const response = await fetch(healthURL(config) + '/healthz', {
        signal: AbortSignal.timeout(3000),
      });
      health = await response.json();
    } catch {}
    console.log(
      JSON.stringify(
        {
          installedVersion: version,
          runningVersion: readInstance(config.dataRoot)?.version,
          health,
          origin: config.origin,
          profileFile,
          dataRoot: config.dataRoot,
          platform: process.platform,
          arch: process.arch,
          node: process.version,
          ...(command === 'doctor'
            ? {
                glibc: (process.report.getReport() as any).header.glibcVersionRuntime,
                service: unitName(config),
                serviceActive: serviceActive(config),
                databaseProcesses: activeDatabaseProcesses(config.dataRoot),
              }
            : {}),
        },
        null,
        2,
      ),
    );
    return;
  }
  throw new Error('未知命令：' + command);
}
const run =
  command === 'version'
    ? main()
    : withEnvironmentProxy(main, () => {
        if (!['update', 'serve'].includes(command || '') || values.help) return;
        const selected = resolveProfileFile(values.profile, process.env, {
          installRoot: values['install-root'],
        });
        return loadDownloadProxy(selected);
      });
run.catch((e: Error) => {
  if (e instanceof UpgradeSourceUnavailableError) {
    if (command === 'self-check' && process.env.DOOKNOW_UPGRADE_CHECK === '1') {
      console.log(JSON.stringify(e.knowledgeRoot));
      process.exitCode = UPGRADE_SOURCE_UNAVAILABLE_EXIT;
      return;
    }
    if (command === 'update' && process.env.DOOKNOW_INSTALL_WIZARD === '1') {
      console.error(e.message);
      process.exitCode = UPGRADE_SOURCE_UNAVAILABLE_EXIT;
      return;
    }
  }
  console.error(managementError(e));
  process.exitCode = 1;
});
