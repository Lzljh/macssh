import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import Foundation

func renderTerm(_ out: String, blobs: [(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)], grid: Bool) {
    let w = 1920, h = 1080
    guard let ctx = CGContext(
        data: nil, width: w, height: h,
        bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { fatalError("no ctx") }

    ctx.setFillColor(CGColor(red: 0.055, green: 0.067, blue: 0.086, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

    if grid {
        ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.045))
        ctx.setLineWidth(1)
        for x in stride(from: 0, through: w, by: 72) {
            ctx.move(to: CGPoint(x: CGFloat(x), y: 0))
            ctx.addLine(to: CGPoint(x: CGFloat(x), y: CGFloat(h)))
        }
        for y in stride(from: 0, through: h, by: 72) {
            ctx.move(to: CGPoint(x: 0, y: CGFloat(y)))
            ctx.addLine(to: CGPoint(x: CGFloat(w), y: CGFloat(y)))
        }
        ctx.strokePath()
        ctx.setStrokeColor(CGColor(red: 0.25, green: 0.55, blue: 1, alpha: 0.06))
        for x in stride(from: 0, through: w, by: 360) {
            ctx.move(to: CGPoint(x: CGFloat(x), y: 0))
            ctx.addLine(to: CGPoint(x: CGFloat(x), y: CGFloat(h)))
        }
        ctx.strokePath()
    }

    for b in blobs {
        let g = CGGradient(
            colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
            colors: [
                CGColor(red: b.2, green: b.3, blue: b.4, alpha: b.5),
                CGColor(red: b.2, green: b.3, blue: b.4, alpha: 0)
            ] as CFArray, locations: [0, 1])!
        ctx.drawRadialGradient(
            g,
            startCenter: CGPoint(x: b.0 * CGFloat(w), y: (1 - b.1) * CGFloat(h)), startRadius: 0,
            endCenter: CGPoint(x: b.0 * CGFloat(w), y: (1 - b.1) * CGFloat(h)), endRadius: b.6 * CGFloat(w),
            options: [])
    }

    guard let img = ctx.makeImage() else { fatalError("no img") }
    let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
    CGImageDestinationFinalize(dest)
    print("written \(out)")
}

let dir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "."
let dim: CGFloat = 0.16

renderTerm("\(dir)/tw-mesh.jpg", blobs: [
    (0.15, 0.25, 0.10, 0.45, 0.55, dim, 0.5),
    (0.80, 0.20, 0.20, 0.18, 0.60, 0.12, 0.45),
    (0.50, 0.85, 0.05, 0.22, 0.42, 0.14, 0.55),
], grid: false)

renderTerm("\(dir)/tw-warm.jpg", blobs: [
    (0.75, 0.30, 0.70, 0.28, 0.12, 0.11, 0.48),
    (0.20, 0.80, 0.45, 0.10, 0.18, 0.12, 0.52),
], grid: false)

renderTerm("\(dir)/tw-green.jpg", blobs: [
    (0.30, 0.70, 0.08, 0.40, 0.22, 0.10, 0.5),
    (0.85, 0.15, 0.10, 0.35, 0.20, 0.09, 0.45),
], grid: true)

renderTerm("\(dir)/tw-grid.jpg", blobs: [
    (0.5, 0.5, 0.12, 0.25, 0.45, 0.07, 0.7),
], grid: true)
