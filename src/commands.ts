/**
 * `/gt` Host command: account login, one-click AI setup, status, and remote
 * control. The browser half decorates the bare command with a popup menu;
 * the text subcommands work without it.
 */
import type { Context } from '@deepseek-ai/cordis'

import { GOOFTOKEN_COMMAND } from './constants.js'
import type { Logger } from './config.js'
import type { RemoteCommandController, RemoteCommandResult } from './controller.js'

export type { RemoteCommandController, RemoteCommandResult } from './controller.js'

interface CommandInvocationLike {
  readonly agent?: { readonly id: unknown }
  readonly rawInput: string
  readonly signal?: AbortSignal
}

interface CommandDefinitionLike {
  name: string
  description: string
  input?: { hint: string }
  handler(invocation: CommandInvocationLike): RemoteCommandResult | Promise<RemoteCommandResult>
}

interface CommandsLike {
  register(definition: CommandDefinitionLike): () => void
}

const USAGE = [
  '用法：',
  '/gt                          打开 GoofToken 菜单（登录、一键配置、远控）',
  '/gt login                    登录 GoofToken（设备授权，浏览器确认代码）',
  '/gt setup [keep-default]     一键配置 AI API Key、模型与搜索（Web UI 弹层选择模型/档位）',
  '/gt logout                   吊销令牌并清理本机凭据',
  '/gt status                   查看账号、配置、隧道与远控状态',
  '/gt remote on|off|status     开启/关闭当前会话远控，或查看状态',
  '/gt remote name [标题|reset] 查看或自定义宿主标题',
  '/gt remote approve <安全码>  批准首次连接的远控客户端',
  '/gt remote reset <id|安全码> 清理客户端密钥记录（小程序重装后重新配对）',
].join('\n')

function error(text: string): RemoteCommandResult {
  return { kind: 'error', text }
}

function parse(rawInput: string): { command: string; rest: string } {
  const text = rawInput.trim()
  if (!text) return { command: '', rest: '' }
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text)
  return {
    command: (match?.[1] ?? '').toLowerCase(),
    rest: (match?.[2] ?? '').trim(),
  }
}

function sessionIdOf(invocation: CommandInvocationLike): string | undefined {
  const id = invocation.agent?.id
  if (id === undefined || id === null) return undefined
  const text = String(id).trim()
  return text || undefined
}

async function runRemote(
  controller: RemoteCommandController,
  invocation: CommandInvocationLike,
  rest: string,
): Promise<RemoteCommandResult> {
  const { command, rest: value } = parse(rest)
  const sessionId = sessionIdOf(invocation)
  switch (command) {
    case '':
    case 'status':
      return controller.status()
    case 'on':
    case 'off': {
      if (!sessionId) return error('当前没有活动会话，无法开启会话远控。')
      if (value) return error(`未知的 ${command} 参数：${value}\n${USAGE}`)
      return controller.session(sessionId, command === 'on')
    }
    case 'name':
      return controller.name(value || undefined)
    case 'approve':
      if (!value) return error(`用法：/gt remote approve <安全码>\n${USAGE}`)
      return controller.approve(value)
    case 'reset':
      if (!value) return error(`用法：/gt remote reset <clientId|安全码>\n${USAGE}`)
      return controller.reset(value)
    case 'clients':
      return controller.status()
    default:
      return error(`未知的 /gt remote 子命令：${command}\n${USAGE}`)
  }
}

export function registerGoofTokenCommand(
  ctx: Context,
  controller: RemoteCommandController,
  log: Logger,
): () => void {
  let commands: CommandsLike | undefined
  try {
    commands = ctx.get('commands') as CommandsLike | undefined
  } catch {
    commands = undefined
  }
  if (!commands?.register) {
    log.warn('commands 服务不可用，/gt 未注册')
    return () => undefined
  }

  return commands.register({
    name: GOOFTOKEN_COMMAND,
    description: 'GoofToken：登录、一键配置 AI API Key/模型/搜索与远控',
    input: { hint: 'login | setup | logout | status | remote' },
    async handler(invocation) {
      const { command, rest } = parse(invocation.rawInput)
      const sessionId = sessionIdOf(invocation)
      try {
        switch (command) {
          case '':
            return await controller.status()
          case 'login':
            if (rest) return error(`未知的 login 参数：${rest}\n${USAGE}`)
            return await controller.login(sessionId)
          case 'setup': {
            const keepDefault = rest === 'keep-default' || rest === '--keep-default'
            if (rest && !keepDefault) return error(`未知的 setup 参数：${rest}\n${USAGE}`)
            return await controller.setup(sessionId, keepDefault)
          }
          case 'logout':
            return await controller.logout()
          case 'status':
            return await controller.status()
          case 'remote':
            return await runRemote(controller, invocation, rest)
          default:
            return error(`未知的 /gt 子命令：${command}\n${USAGE}`)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        log.warn(`/gt ${command} 失败: ${message}`)
        return error(`/gt 失败：${message}`)
      }
    },
  })
}
