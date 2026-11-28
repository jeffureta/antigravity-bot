import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

struct IconTarget {
    let filename: String
    let size: Int
}

let targets = [
    IconTarget(filename: "web/public/apple-touch-icon.png", size: 180),
    IconTarget(filename: "web/public/icon-192.png", size: 192),
    IconTarget(filename: "web/public/icon-512.png", size: 512)
]

func renderIcon(size: Int, outputPath: String) throws {
    let width = size
    let height = size
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        throw NSError(domain: "IconGen", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create CGContext"])
    }

    let s = CGFloat(size)
    ctx.translateBy(x: 0, y: s)
    ctx.scaleBy(x: 1, y: -1)

    // Opaque deep obsidian gradient background (#151726 -> #07080E)
    let gradColors = [
        CGColor(red: 0x15 / 255.0, green: 0x17 / 255.0, blue: 0x26 / 255.0, alpha: 1.0),
        CGColor(red: 0x07 / 255.0, green: 0x08 / 255.0, blue: 0x0E / 255.0, alpha: 1.0)
    ] as CFArray
    if let gradient = CGGradient(colorsSpace: colorSpace, colors: gradColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            gradient,
            start: CGPoint(x: 0, y: 0),
            end: CGPoint(x: s, y: s),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
    }

    // Subtle Antigravity cobalt glow (#3B82F6)
    let glowColors = [
        CGColor(red: 0x3B / 255.0, green: 0x82 / 255.0, blue: 0xF6 / 255.0, alpha: 0.28),
        CGColor(red: 0x3B / 255.0, green: 0x82 / 255.0, blue: 0xF6 / 255.0, alpha: 0.0)
    ] as CFArray
    if let glow = CGGradient(colorsSpace: colorSpace, colors: glowColors, locations: [0.0, 1.0]) {
        ctx.drawRadialGradient(
            glow,
            startCenter: CGPoint(x: s * 0.50, y: s * 0.48),
            startRadius: 0,
            endCenter: CGPoint(x: s * 0.50, y: s * 0.48),
            endRadius: s * 0.42,
            options: []
        )
    }

    // Orbit ring
    ctx.setStrokeColor(CGColor(red: 0x60 / 255.0, green: 0xA5 / 255.0, blue: 0xFA / 255.0, alpha: 0.90))
    ctx.setLineWidth(max(4.0, s * 0.048))
    ctx.strokeEllipse(in: CGRect(x: s * 0.21, y: s * 0.21, width: s * 0.58, height: s * 0.58))

    // Antigravity chevron / spark core in crisp white
    ctx.setFillColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0))
    let core = CGMutablePath()
    core.move(to: CGPoint(x: s * 0.50, y: s * 0.28))
    core.addLine(to: CGPoint(x: s * 0.67, y: s * 0.64))
    core.addLine(to: CGPoint(x: s * 0.50, y: s * 0.55))
    core.addLine(to: CGPoint(x: s * 0.33, y: s * 0.64))
    core.closeSubpath()
    ctx.addPath(core)
    ctx.fillPath()

    guard let image = ctx.makeImage() else {
        throw NSError(domain: "IconGen", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to make CGImage"])
    }
    let url = URL(fileURLWithPath: outputPath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw NSError(domain: "IconGen", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to create PNG destination"])
    }
    CGImageDestinationAddImage(dest, image, nil)
    if !CGImageDestinationFinalize(dest) {
        throw NSError(domain: "IconGen", code: 4, userInfo: [NSLocalizedDescriptionKey: "Failed to write PNG"])
    }
}

for target in targets {
    try renderIcon(size: target.size, outputPath: target.filename)
    print("Generated \(target.filename) (\(target.size)x\(target.size))")
}
