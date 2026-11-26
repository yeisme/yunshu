// 让 macOS 自己（IconServices，Dock / Finder 用的同一条路径）给出某个 .app 的图标，
// 分别画到 128 / 64 / 32 像素的 1x 位图里写成 PNG：<前缀>-128.png 等。
// 用法：swift system-render.swift <绝对路径的.app> <输出前缀>
// 注意：NSWorkspace 只认绝对路径；传相对路径会静默返回通用文档图标。
import AppKit

let args = CommandLine.arguments
guard args.count == 3, args[1].hasPrefix("/") else {
    FileHandle.standardError.write("usage: system-render.swift <absolute path to .app> <output prefix>\n".data(using: .utf8)!)
    exit(2)
}
let icon = NSWorkspace.shared.icon(forFile: args[1])
for px in [128, 64, 32] {
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { exit(1) }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    icon.draw(in: NSRect(x: 0, y: 0, width: px, height: px), from: .zero, operation: .copy, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
    try png.write(to: URL(fileURLWithPath: "\(args[2])-\(px).png"))
}
