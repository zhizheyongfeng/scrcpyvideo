# LANCast 投屏

局域网内，**电脑浏览器零安装**投屏到**安卓电视**。面向"电脑不能随意安装软件"的办公/教学场景。

## 原理

- 电视安装 APK（服务端）：内置 HTTPS 网页服务 + WebSocket 信令 + WebRTC 接收 + 硬解全屏播放。
- 电脑零安装：Chrome/Edge 打开电视显示的网址，用浏览器原生 `getDisplayMedia` 抓屏 + WebRTC H.264 直推电视。
- 投屏接管模型：请求者进队列，占用者在浏览器看到全部请求，可「同意接管」或「全部拒绝」；60 秒不响应视为拒绝；授权后其余请求继续排队。

## 首次使用（每台电脑一次）

1. 电视打开 App，屏幕上显示 `https://<电视IP>:8443/` 和二维码。
2. 电脑浏览器打开该地址。
3. 若页面提示证书不受信任：点击页面里的「下载证书」→ 安装到 Windows **当前用户** → 受信任的根证书颁发机构（无需管理员权限）→ 刷新页面。
4. 输入备注名 → 连接 → 开始投屏，选择要共享的整个屏幕或某个窗口。

## 目录结构

```
web/           浏览器端控制页（电视与开发服务器共用）
dev-server/    开发服务器：HTTPS + WebSocket 信令 + 队列状态机（镜像电视逻辑）
tv-app/        安卓电视应用（Kotlin）
```

## 开发

```bash
# 开发服务器（浏览器对浏览器验证全链路）
cd dev-server && npm install && npm start
# 浏览器打开 https://<本机IP>:8443/  和  /receiver.html（模拟电视）

# 电视端 APK
cd tv-app && ./gradlew :app:assembleDebug
# 产出：tv-app/app/build/outputs/apk/debug/app-debug.apk
```

## 技术要点

- 电视端运行时用 BouncyCastle 生成自签名证书，SAN 含当前局域网 IP，IP 变化自动重新生成。
- 信号协议见 `dev-server/server.js` 顶部注释。
- MVP 固定视频单流（无音频）、1080p/30fps 上限、等比适配黑边渲染。
