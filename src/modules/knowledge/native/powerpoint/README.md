# 知识库 PPTX 格式内核

该模块由项目自行实现。输入、输出都是当前授权会话的内存字节，不查找文件路径、不运行外置办公软件、不发起网络请求。浏览器运行时依赖 DOM XML、Canvas 2D、`CompressionStream('deflate-raw')` 和 `DecompressionStream('deflate-raw')`，不新增前端包依赖。

## 使用约定

1. 宿主完成知识库授权、源文件身份记录、OOXML 安全校验及惰性对象隔离后，传入 `Uint8Array` 给 `openNativePowerPoint`；本模块不代替宿主安全检查。只接受标准 OOXML 包，ZIP64、加密及分卷包不支持。
2. `slideCount` 使用演示顺序，不按 ZIP 文件名排序；`renderSlide(index)` 按需读取目标页、版式、母版和主题。返回的对象以 EMU 为单位，并标明 `origin`、`editableText`、`editableBounds` 和当前页 `warnings`。只有 `origin === 'slide'` 的可编辑对象才允许提交。
3. 对已返回的 `imagePart` 调 `readImage`，按实际位图格式解码为 `ImageBitmap` 等 `CanvasImageSource`。`drawNativeSlide(context, frame, {width, height, images})` 使用像素视口，等比绘制当前页。宿主负责释放已解码的位图。
4. `replaceText(index, id, expectedText, newText)` 只修改单一普通文字对象；富文本多段、多运行、动态域和锁定对象拒绝修改。`moveShape(index, id, expectedRect, newRect)` 修改显式定位图形的平移与缩放；参数包含 `x, y, width, height`，单位为 EMU。只改对应 OOXML 字符或坐标，不重新序列化整页。
5. `save()` 只产生结果字节，不等于已写原件。宿主须做授权复核、源版本 CAS、受保护替换及冲突保稿。未修改时整个包逐字节一致；有改动时复用其他部件已有的本地 ZIP 记录。

## 已验证与边界

- 读取、最小文本及位置补丁、坐标冲突、锁定／签名、XML 和压缩包拒绝路径有独立测试。
- 指定的 66 页样件覆盖封面的段落样式继承、主题渐变、两张版式图片，并验证保存重开的目标标题、未改部件及原件哈希。该检查是格式内核测试，不是桌面首屏时间或逐页视觉验收。
- 当前绘制以文字框、矩形和包内位图为主；复杂矢量图形、图表、表格、组合、动画和多媒体未实现完整绘制。不可根据封面通过就声称全稿视觉等价。未改动的部件原样保留，不会以绘制结果重新生成整个演示文稿。

## 复现

在 `test-runtime` 目录使用 Node.js 24 或更高版本，执行 `npm install --no-package-lock --ignore-scripts`，然后执行 `npm test`。可选环境变量 `CR150_SPECIMEN_PPTX` 指向指定原件（只读）；未设置时真实样件测试明确跳过。测试专用的 JSZip、JSDOM、Canvas 实现不随产品引入。原件和生成的输出均不落入测试目录。
