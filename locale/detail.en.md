# ChatGPT accounts for DSH

[简体中文](../README.md) · [Build and test](../CONTRIBUTING.md) · [MIT license](../LICENSE)

Use your ChatGPT accounts in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) on the desktop. Pick a model under the account you want to use, work with DSH tools, generate and edit images, and check the remaining allowance in the sidebar.

**Tested configuration** · Plugin `0.14.6` · DSH `0.4.0-rc.1` (preview) · Codex `0.177.1`. Offline tests ran on Windows x64.

> This is an independent community plugin for a trusted local desktop. Bind DSH to loopback and turn off remote access. Chat and images use the selected account’s allowance. Available models and tools depend on your plan and workspace.

## Quick start

1. For the local build, use `dsh-chatgpt-accounts-0.14.6.tgz` or [build from source](../CONTRIBUTING.md). Public releases are on [GitHub](https://github.com/Carvyo/dsh-chatgpt-accounts/releases). The source ZIP is for development.
2. In DSH, open **Plugins → Add plugin**, select the package and enable it. Installation and updates need internet access to fetch the Codex component for your platform.
3. Open **Plugins → ChatGPT accounts → Settings** and choose **Sign in with ChatGPT**. Confirm your account and workspace on OpenAI’s page. If the browser does not open, choose **Authorize in browser**. Keep the authorization link private.
4. Back in DSH, choose a model and reasoning level under **ChatGPT · account name** in the conversation model picker. Models sync on sign-in. Use **Models → Sync models** whenever you want to refresh the list.

**Upgrading** · Wait for active tasks to finish and add the new package to your existing DSH profile. The plugin keeps the `dsh-chatgpt-accounts` package ID and data directory so you can reuse sign-ins and model preferences. The plugin page and **Settings → ChatGPT subscription** share the same data.

## Accounts and models

![Account usage, model search, toggles and context window controls](../docs/models-dark.png)

The screenshots use sample data and show the Chinese interface. [Light theme](../docs/models-light.png) · [Images](../docs/images-dark.png) · [Preferences](../docs/preferences-light.png)

| Task | How it works |
| --- | --- |
| Manage accounts | Sign in at the top of the settings page. Open **Account details** to rename, sign out or remove an account. The conversation model picker determines which account handles chat. |
| Find a model | Select the account, open **Models**, sync, and search by name or ID. Turn off **Enabled only** to see disabled entries. Switching accounts resets the filter. |
| Set a context window | Use the account maximum, 128K, 256K, 512K, 1M or a custom token count. A manual setting affects DSH budgeting and compaction. The service still enforces its own limits. |
| Change speed | Select the reasoning level in the conversation. A lightning switch appears when fast mode is available. Fast mode can consume allowance more quickly. The preference is specific to the conversation, account and model. |
| Check the compaction threshold | The conversation context panel estimates the threshold before sending. Since DSH 0.4.0-alpha.2, the active window ratio and compaction headroom determine the threshold. Output reservation only affects a proportionally retained conversation tail. Hide it under **Preferences**. |

Sync queries the account and workspace catalog without sending a test message. New models are enabled by default. Disabled models and custom windows survive a sync. **Enablement and window settings are shared across local accounts by model ID.** A failed sync leaves the old list in place.

GPT-6.3 Astra can reuse a fixed Codex parent template across new chats and independent subagents in the same workspace. This requires matching account and login, preset, model settings, tools, effort, speed tier, and a matching prefix of system instructions, workspace instructions and skill catalog. Conversation history, tool results and Persistent budgets stay in separate temporary branches. Without trusted workspace context, templates stay separate. Restarting the plugin clears the in-memory index. Cache hits depend on the service.

A running task uses the loaded catalog. If parameters for the selected model are missing, the plugin asks you to sync before sending history. Persistent mode keeps budget instructions in a stable position during each DSH turn. After an update, a long pause or changes to effort, history or tools, the service may need to rebuild its prompt cache. Compare consecutive requests for the same task in the Requests view. The service reports cache usage.

## Generate and edit images

Image generation is on by default. Select a model from this plugin and ask for an image, such as a city street on a rainy evening. Results return as attachments to the requesting conversation. Choose **Edit this image** on an earlier result to add it to your draft and describe the change. Each request can reference up to two PNG, JPEG or WebP files in the current conversation, up to 32 MiB each.

- **Image account** follows the chat account by default. If you chat with account A and choose account B for images, the prompt and selected reference images are sent through B. Generation and edits use B’s allowance. The result appears in A’s conversation. If B becomes unavailable, sign in again or select another account.
- **Cross-session generation** is off by default. When enabled, requests dispatched by other plugins can consume image allowance. The target conversation must use a model from this plugin and allow the image tool. Attachments stay in that conversation unless the dispatching plugin forwards them.
- Requests marked by DSH as scheduled or from a non-owner cannot use this tool. Team members can still handle user tasks claimed through `channel_read` with the general cross-session option off. Disable conversation image generation to remove the image tool entirely.

## Usage and privacy

The sidebar shows the weekly amount remaining on the inner ring and five-hour amount remaining on the outer ring. Pro accounts show only the weekly ring. Click to see reset times and refresh usage. A pending reading shows the last available figure. The low quota reminder appears at 10% remaining or less and leaves tasks running. You can turn it off per account.

Under **Preferences → Account data source**, automatic mode first checks the plugin account and may query a local Codex installation for missing readings if the identity matches. Choose **ChatGPT subscription usage** to use only the plugin account. The local Codex source requires Codex CLI signed in to the same account and workspace. Checking usage does not generate chat replies.

**What is sent**

- Codex sends OpenAI the messages, instructions, tool definitions and tool results needed for chat. Switching accounts affects subsequent requests. Continuing the conversation can send prior context through the new account. Start a fresh conversation to keep histories separate.
- The image account sends the prompt and selected reference images. The generated result returns to the chat as a tool result.
- DSH manages auxiliary tasks such as titles, translations and timeline reports separately. Check the auxiliary model settings in DSH to change or disable these requests.

**What stays on disk**

Codex stores file-based credentials separately for each account. The default state directory is `chatgpt-accounts/` under the DSH profile. It includes `managed-quota/` for Codex sign-ins and `preferences.json` for preferences. DSH’s credential service also stores account records, email addresses, workspace information, model catalogs and usage readings. Email addresses are masked by default. The eye button temporarily reveals the selected address.

Signing out interrupts requests for that account and clears its local authorization, models and quota data. Removing the account also deletes its registration. DSH history and attachments remain. Other devices may still be signed in.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| A new model is missing | Verify the workspace, sync again and clear the filters. Availability follows the selected account’s Codex catalog. |
| Authorization expired | Sign back in to the account and workspace identified by the error, then decide whether to retry. |
| Image tool is missing | Check the conversation model, image switch, fixed account and local access settings. Check cross-session permissions for child conversations. |
| No credit balance appears | Some accounts only report usage windows. Missing balances are shown as unavailable. A reported zero is displayed as zero. |

When [reporting an issue](https://github.com/Carvyo/dsh-chatgpt-accounts/issues), include the DSH and plugin versions, operating system, reproduction steps and expected behavior. You can copy a redacted diagnostic report under **Preferences**. Review it before sharing. **Never post authorization links, credentials, account directories, raw request logs or private conversation content.**

## Authentication and licensing

This plugin is independent of OpenAI and DeepSeek. It uses Codex app-server authentication. [OpenAI’s guidance](https://learn.chatgpt.com/docs/app-server#auth-endpoints) allows existing local or open-source integrations using this method to continue and recommends [Sign in with ChatGPT](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt). App-server authentication is prohibited for commercial or hosted services. [Applicable service terms](https://openai.com/policies/terms-of-use/) and workspace policies still apply.

- Original code is [MIT licensed](../LICENSE). Parts of the message and attachment conversion code come from [Kanner’s dsh-plugin-chatgpt](https://github.com/ckanner/dsh-plugin-chatgpt/tree/7552df76c165a82ea2148e2ebde696064b86a8ed). The [upstream MIT license and attribution](../Upstream%20参考实现/LICENSE) are included.
- [OpenAI Codex](https://github.com/openai/codex) is an Apache-2.0 dependency. The sidebar usage icon comes from the [Sign in with ChatGPT DevKit](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/assets/README.md). The code license grants no trademark rights.
