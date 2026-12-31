# Windows 适配说明

当前包内的 `helper/macos/` 是 macOS LaunchAgent 模板，Windows 不能直接使用。Windows 目标电脑需要做以下适配。

## 1. 准备依赖

- Python 3（建议使用 python.org 安装版，并记录 `python.exe` / `pythonw.exe` 的绝对路径）。
- mpv（建议解压到一个稳定目录，例如 `C:\Tools\mpv\mpv.exe`，记录完整路径）。
- 目标电脑必须能访问 NAS：
  - `http://192.168.112.43:18000`
  - `http://192.168.112.43:18097`

## 2. 部署助手

1. 选择配置目录，例如 `%LOCALAPPDATA%\AmaneMini`。
2. 复制：
   - `helper/amane-mini-helper.py`
   - `helper/config.example.json` → `config.json`
3. 修改 `config.json`：
   - `token`：生成一个新的随机 helper token。
   - `mpv`：填写 Windows 上 mpv.exe 的绝对路径，注意 JSON 中反斜杠需要写成 `\\`。
   - `allowed_url_prefixes`：保持 Amane/Jellyfin 两个前缀，或按实际 NAS 地址修改。
4. 手动启动测试：
   ```powershell
   python C:\path\AmaneMini\amane-mini-helper.py --config C:\path\AmaneMini\config.json
   ```
   然后带 token 测试：
   ```powershell
   Invoke-RestMethod -Uri http://127.0.0.1:8766/health -Headers @{"X-Amane-Helper-Token"="<token>"}
   ```

## 3. Windows 自启

推荐用“任务计划程序”创建“登录时触发”的任务：

- 触发器：当前用户登录时。
- 操作：启动 `pythonw.exe`（或 `python.exe`），参数：
  `C:\path\AmaneMini\amane-mini-helper.py --config C:\path\AmaneMini\config.json`
- 起始于：AmaneMini 目录。
- 勾选“使用最高权限运行”不是必须的；按用户环境决定。
- 确认助手随登录启动后监听 `127.0.0.1:8766`。

也可以使用启动文件夹快捷方式，但任务计划程序更可控。

## 4. Windows 兼容性检查

`amane-mini-helper.py` 使用标准库和 `subprocess.Popen`。当前来源 Mac 版本使用：

```python
start_new_session=True
```

Windows 的 Python 可能不支持该 POSIX 行为。如果启动 mpv 时报错，按下面方式适配：

```python
kwargs = dict(
    stdin=subprocess.DEVNULL,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
    close_fds=True,
)
if os.name == "nt":
    kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
else:
    kwargs["start_new_session"] = True
proc = subprocess.Popen(args, **kwargs)
```

然后验证 mpv 能启动、系统置顶参数有效、窗口在关闭 Edge 后仍存在。

## 5. 脚本端

三个脚本仍然通过 `http://127.0.0.1:8766` 访问助手，Windows 上不需要改脚本的助手地址。只需保证：

- 每个脚本 GM 里的 `amane_helper_token` 与 `config.json` 的 `token` 一致。
- Tampermonkey 允许访问 `127.0.0.1`，JavdbBuddy 还要允许访问 `192.168.112.43`。
- 如果目标 Windows 有防火墙提示，只允许本机回环访问即可。
