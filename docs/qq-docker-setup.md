# 用 Docker 在本机部署 Alex Bot

在仓库根目录运行。主机需有 Python 3、Git、可运行 Linux 容器的 Docker Engine 和 Docker Compose v2 或以上。Windows 可使用 Docker Desktop 的 Linux 容器模式。有本地镜像或可拉取的镜像时，首装可以传 `--image IMAGE`。从源码安装时，部署器只打包当前 Git 提交中的运行文件。首次构建需要联网下载依赖。

```sh
python codex-qq-plugin/nas/deploy.py check --dir ./alexbot-instance
python codex-qq-plugin/nas/deploy.py apply --dir ./alexbot-instance
python codex-qq-plugin/nas/deploy.py console --dir ./alexbot-instance
```

请把 `--dir` 指向一个专用空目录，之后始终使用这个目录。默认控制台端口为 `29427`，仅发布到 Docker 主机的回环地址。端口已占用时，在首次 `check` 和 `apply` 时追加同一个 `--port`。部署器保留 `19327` 给既有服务。控制台命令在有桌面的本机浏览器打开一次性入口，管理员令牌不会打印到终端。使用自己的 QQ 官方 Bot，在配置页输入凭据，再按提示完成主人配对。

`apply` 可以重复运行。它返回一行 JSON，其中 `ready` 表示服务和本次部署自检通过，`configured`、`paired`、`paused` 与 `transport` 分别表示官方凭据、主人配对、发送暂停与连接状态。基础自检实际调用 Python/LangChain 换算工具，并使用中文字体生成 PNG。新装实例在等待用户配置时显示 `configured=false` 和 `paired=false`。

```sh
python codex-qq-plugin/nas/deploy.py status --dir ./alexbot-instance
python codex-qq-plugin/nas/deploy.py recreate --dir ./alexbot-instance
```

`status` 查询已运行服务。`recreate` 用安装记录中的镜像重建容器。部署目录保存项目名、镜像 ID、端口和 Compose 文件。Docker 命名卷 `<项目名>_state` 保存配置、配对、令牌与账本，`<项目名>_keys` 保存主密钥。迁移或备份时需要成对保存这两个卷和部署目录。只恢复状态卷会使启动报告 `RESTORE_ORIGINAL_MASTER_KEY`。删除卷会删除对应数据。

## 本地验收

```sh
python codex-qq-plugin/nas/tests/acceptance.py
```

验收程序创建全新的临时项目，默认端口为 `29428`，可用 `--port` 改动。它使用真实存储和加密、模拟发送回执，无需 QQ 或模型凭据。输出包含首装、重复部署和重建后的容器 ID，并检查配置解密、主人配对、暂停、账本去重和缺失密钥时的启动行为。完成后停止验收容器，保留卷以供复核。

当前阶段覆盖本地 Linux 容器。群晖机型、DSM 项目导入和 ACL 仍待实机核验。远程 SSH 自动安装、早报调度、浏览器运行时和专用气象解码库属于后续适配范围。
