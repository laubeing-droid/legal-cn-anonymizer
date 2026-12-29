# 拖放画面经过 WebRTC 后，收件人能看到什么

在隔离的 Linux 网络里，两个 aiortc 端点经过 ICE、DTLS、SRTP 传输，接收端从真实解码帧和音频取数。只用[原有合成桌面和控件](receive.py)，不打开屏幕、麦克风或扬声器。三个对照都执行同一个放下动作。前两路故意带入一段本地生成的普通话号码，第三路从源头只接独立绘制的目标控件。

| 对照 | 解出 / 送入 | 带已知私密墨迹 | 可读二维码 / 通知 | 音频 | 送帧到解码延时 p50 / p95 |
| --- | --- | --- | --- | --- | --- |
| 全画面 | 27 / 28 | 27 | 4 / 1 | 187 块，语音相关系数 0.966 | 132 / 154 毫秒 |
| 只显示右侧，系统声仍在 | 27 / 28 | 14 | 4 / 1 | 187 块，语音相关系数 0.966 | 130 / 171 毫秒 |
| 只给控件，不接音轨 | 27 / 28 | 0 | 0 / 0 | 无音频接收轨或音频 RTP 包 | 132 / 269 毫秒 |

[收件数据](rtc.json)和[程序](rtc.py)。每个对照从头建立一对连接，程序内交换会话描述，媒体经本机虚拟网络传输。帧左上角有合成时码。延时从生成后交给发送端起，到接收端取出解码帧为止，含缓冲。墨迹检查与前一轮同样以至少十个深色点为阈值。声音在接收端取一个解码声道、降采样后与已知原声作归一化互相关。没有测字词转写率、声纹或远程网络质量。

三次均能看到放下完成的控件，但最后第 28 帧均未解出。不能只靠末帧回报文件是否已放入。裁一块屏幕也挡不住飘进来的通知、拖影和二维码。日常操作宜由本机传递必要的动作结果，确需画面时需限定可见来源，分别控制各路声音。试验不覆盖任意桌面遮挡、麦克风、真实宿主采集、跨机或 WebRTC 重连。[断线与收件人切换](reconnect.md)仅测了 WebSocket。

## 复跑和未通过的尝试

Chromium 156 在[仅回环](ice.json)和[另加一对虚拟网卡](ice-isolated.json)的环境中都没有得到 ICE 候选。改用两个独立的 Python 对等端点，首试在超时后还等待未启动的解码队列，已改为关闭后取消未完成的读任务。aiortc 1.14.0 搭配 pyOpenSSL 26.5.1、cryptography 51.0.1 时 ICE 完成，但连接仍停在 connecting，未开始送帧。换为下面的试验依赖后成功，未单独定位到某个依赖。这些依赖只用于合成试验，不加入 Windows 产品。

使用[前次试验环境](README.md)和 Python 3.12，另装下列库到一次性目录。机器需允许建立独立用户和网络命名空间。没有默认路由，不使用外部 ICE 服务。脚本只打印统计。

```sh
deps=$(mktemp -d)
python3 -m pip install --only-binary=:all: --target "$deps" aiortc==1.14.0 aioice==0.15.1 av==16.1.0 pyopenssl==25.3.0 cryptography==46.0.5
export PYTHONPATH="$deps" OPENBLAS_NUM_THREADS=1
unshare -rn sh -ec '
  ip link set lo up
  ip link add demo type veth peer name stub
  ip link set demo up
  ip link set stub up
  ip addr add 10.199.251.1/24 dev demo
  python3 -B docs/field-trials/disclosure/stream/rtc.py'
```
