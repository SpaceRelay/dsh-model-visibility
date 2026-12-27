# dsh-model-visibility

**[English](README.en.md) · 中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的模型可见性插件：控制哪些模型出现在对话界面的模型选择菜单里。

> 本仓库是由 [SpaceRelay](https://github.com/SpaceRelay) 维护的 fork。`0.3.0` 起适配 DeepSeek Harness 0.3，并从 `remote.models.catalog()` 读取目录；仍在使用 DSH 0.2.x 的话，请用上游的 0.2.x 版本。

安装后在设置左侧导航提供一个独立的「**模型可见性**」分区页（紧跟「模型」）：

- 🔍 **搜索** —— 按模型名/ID/渠道名实时过滤
- 🎚️ **逐模型开关** —— 隐藏的模型立即从选择器消失，显示即恢复
- 📦 **渠道级批量** —— 一键隐藏/显示某个 Provider 的全部模型
- ♻️ **一键恢复全部** —— 清空隐藏列表
- 🛡️ **零侵入** —— 只写插件自己的隐藏列表，不改你的 Provider 配置；隐藏正在使用的模型不会中断该会话
- 🆕 **新模型自动可见** —— 插件只记录"要隐藏什么"，Provider 新广告的模型默认出现

## 预览

![模型可见性分区页](https://raw.githubusercontent.com/SpaceRelay/dsh-model-visibility/main/docs/screenshot.png)

## 要求

- **DeepSeek Harness 0.3.x**（本 fork 以 `0.3.0-rc.5` 开发与验证；DSH 0.2.x 请使用上游的 0.2.x 版本）
- Node.js 22+（构建与运行）

## 安装

从本 fork 直接安装适配 DSH 0.3 的版本：

```sh
dsh plugin --profile web add github:SpaceRelay/dsh-model-visibility
```

重启 `dsh web` 后生效。

## 工作原理

- **宿主半**（`lib/index.js`）：`hidden` 字段声明为 `.volatile()`，设置表单写入时由 Loader 把新值原地提交进同一稳定引用（插件不重启），并在源头包装 `ctx.llm.listModels`——会话选择器与设置页拿到的目录都是过滤后的。目录成员资格在 harness 中是"建议性"的，因此隐藏一个正在使用的模型不影响其调度。
- **浏览器半**（`lib/client.js`）：向设置壳注册一个 `settings.section` 分区页；持久状态经 `ctx.configForms` 共享表单读写。模型目录经 DSH 0.3 的 `ctx.remote.models.catalog()` 读取，并监听 `llm/adapters-updated`、`llm/models-updated`、`settings/document-updated`、`credentials/record-updated`、`credentials/reference-updated` 五路失效信号刷新；自身隐藏列表写入触发的设置回显会被忽略，避免重复拉取。页面状态来自"过滤后目录 ∪ 隐藏条目"的并集，隐藏条目携带隐藏时抓取的显示名快照。

## 开发与测试

```sh
pnpm install --ignore-scripts
pnpm test
pnpm run typecheck
```

`pnpm test` 先构建，再运行浏览器半的回归测试（`test/client.test.mjs`，用内存宿主替身加载真实 `lib/client.js`）以及宿主冒烟测试（`scripts/smoke-host.mjs`，核对 Cordis 4.2 的 volatile 更新与目录过滤）。测试不需要网络或 API Key；客户端测试直接读取构建生成的 `lib/client.js`。

## 卸载

```sh
dsh plugin --profile web remove dsh-model-visibility
```

卸载即恢复原状：插件不写入 Provider 配置，隐藏列表随包删除自动失效。

## License

MIT
