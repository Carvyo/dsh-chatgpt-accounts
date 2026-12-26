import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

// 从指定宿主的 package.json 解析 DSH 模块，与运行该版本时使用同一份实现。
if (process.env.DSH_TEST_RUNTIME) {
  const anchor = pathToFileURL(resolve(process.env.DSH_TEST_RUNTIME, 'package.json')).href
  registerHooks({
    resolve(specifier, context, next) {
      return specifier.startsWith('@deepseek-ai/')
        ? next(specifier, { ...context, parentURL: anchor }) : next(specifier, context)
    }
  })
}
