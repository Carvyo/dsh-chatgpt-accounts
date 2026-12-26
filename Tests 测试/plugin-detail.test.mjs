import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readPluginMeta } from '@deepseek-ai/dsh-app-boot'
import { detailImage, languageChain, localFiles, readPackageDocument } from '@deepseek-ai/dsh-plugin-detail'

test('DSH 插件卡片与详情可在未登录时读取中英文使用说明', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const entry = new URL('../index.js', import.meta.url).href
  const meta = readPluginMeta('dsh-chatgpt-accounts', entry)
  assert.ok(meta && !meta.error, meta?.error)
  assert.equal(meta.title.zh, 'ChatGPT 订阅账号')
  assert.equal(meta.title.en, 'ChatGPT accounts')
  assert.match(meta.description.zh, /所选账号的订阅额度/)
  assert.match(meta.description.en, /selected account.s allowance/)

  const files = localFiles(root, 'local')
  for (const [language, path, dataNotice, authorization] of [
    ['zh-CN', 'README.md', '参考图', '商业或托管服务'],
    ['en-US', 'locale/detail.en.md', 'reference images', 'commercial or hosted services'],
    ['de', 'locale/detail.en.md', 'reference images', 'commercial or hosted services'],
  ]) {
    const doc = await readPackageDocument(files, '', languageChain(language), 1024 * 1024, new AbortController().signal)
    assert.equal(doc?.path, path)
    assert.equal(doc?.origin, 'locale')
    const images = Array.from(doc.markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g), match => match[1])
    assert.ok(images.length, '插件详情应显示设置预览')
    for (const image of images) {
      const dest = detailImage(doc.path, image)
      assert.equal(dest?.mediaType, 'image/png')
      const bytes = await files.read(dest.path, 1024 * 1024, new AbortController().signal)
      assert.ok(bytes?.length, '缺少设置预览 ' + dest.path)
    }
    assert.ok(doc.markdown.includes(dataNotice))
    assert.ok(doc.markdown.includes(authorization))
    assert.ok(doc.markdown.includes('https://learn.chatgpt.com/docs/app-server#auth-endpoints'))
  }
})
