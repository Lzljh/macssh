import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import Foundation

struct Blob {
    let x: CGFloat, y: CGFloat
    let radius: CGFloat
    let color: (CGFloat, CGFloat, CGFloat)
    let alpha: CGFloat
}

func render(name: String, size: (Int, Int), base: [(CGFloat, CGFloat, CGFloat)], blobs: [Blob], out: String) {
    let w = size.0, h = size.1
    guard let ctx = CGContext(
        data: nil, width: w, height: h,
        bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { fatalError("no ctx") }

    ctx.setFillColor(CGColor(red: base[0].0, green: base[0].1, blue: base[0].2, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

    let lin = CGGradient(
        colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
        colors: [
            CGColor(red: base[1].0, green: base[1].1, blue: base[1].2, alpha: 1),
            CGColor(red: base[2].0, green: base[2].1, blue: base[2].2, alpha: 1)
        ] as CFArray, locations: [0.25, 1])!
    ctx.drawLinearGradient(lin, start: CGPoint(x: 0, y: CGFloat(h)), end: CGPoint(x: CGFloat(w), y: 0), options: [])

    for b in blobs {
        let g = CGGradient(
            colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
            colors: [
                CGColor(red: b.color.0, green: b.color.1, blue: b.color.2, alpha: b.alpha),
                CGColor(red: b.color.0, green: b.color.1, blue: b.color.2, alpha: 0)
            ] as CFArray, locations: [0, 1])!
        ctx.drawRadialGradient(
            g,
            startCenter: CGPoint(x: b.x * CGFloat(w), y: (1 - b.y) * CGFloat(h)), startRadius: 0,
            endCenter: CGPoint(x: b.x * CGFloat(w), y: (1 - b.y) * CGFloat(h)), endRadius: b.radius * CGFloat(w),
            options: [])
    }

    let vig = CGGradient(
        colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
        colors: [CGColor(red: 0, green: 0, blue: 0, alpha: 0), CGColor(red: 0, green: 0, blue: 0, alpha: 0.55)] as CFArray,
        locations: [0.55, 1])!
    ctx.drawRadialGradient(
        vig,
        startCenter: CGPoint(x: CGFloat(w) / 2, y: CGFloat(h) / 2), startRadius: 0,
        endCenter: CGPoint(x: CGFloat(w) / 2, y: CGFloat(h) / 2), endRadius: CGFloat(max(w, h)) * 0.75,
        options: [])

    guard let img = ctx.makeImage() else { fatalError("no img") }
    let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
    let opts: CFDictionary = [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary
    CGImageDestinationAddImage(dest, img, opts)
    CGImageDestinationFinalize(dest)
    print("written \(out)")
}

let mode = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "all"
let dir = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "."

if mode == "aurora" || mode == "all" {
    render(
        name: "aurora", size: (2560, 1440),
        base: [(0.008, 0.031, 0.063), (0.039, 0.086, 0.157), (0.004, 0.016, 0.039)],
        blobs: [
            Blob(x: 0.18, y: 0.22, radius: 0.55, color: (0.10, 0.55, 0.62), alpha: 0.50),
            Blob(x: 0.72, y: 0.15, radius: 0.48, color: (0.23, 0.20, 0.65), alpha: 0.42),
            Blob(x: 0.52, y: 0.78, radius: 0.60, color: (0.05, 0.24, 0.45), alpha: 0.48),
            Blob(x: 0.92, y: 0.82, radius: 0.40, color: (0.38, 0.14, 0.55), alpha: 0.30),
            Blob(x: 0.05, y: 0.90, radius: 0.35, color: (0.02, 0.42, 0.40), alpha: 0.28),
        ],
        out: "\(dir)/wall-aurora.jpg")
}

if mode == "ember" || mode == "all" {
    render(
        name: "ember", size: (2560, 1440),
        base: [(0.047, 0.020, 0.031), (0.129, 0.055, 0.078), (0.024, 0.008, 0.016)],
        blobs: [
            Blob(x: 0.80, y: 0.25, radius: 0.52, color: (0.85, 0.29, 0.13), alpha: 0.34),
            Blob(x: 0.15, y: 0.75, radius: 0.58, color: (0.55, 0.09, 0.22), alpha: 0.38),
            Blob(x: 0.50, y: 0.50, radius: 0.70, color: (0.30, 0.06, 0.12), alpha: 0.40),
            Blob(x: 0.33, y: 0.12, radius: 0.32, color: (0.95, 0.55, 0.18), alpha: 0.18),
        ],
        out: "\(dir)/wall-ember.jpg")
}

if mode == "nebula" || mode == "all" {
    render(
        name: "nebula", size: (2560, 1440),
        base: [(0.012, 0.012, 0.035), (0.055, 0.039, 0.110), (0.004, 0.004, 0.020)],
        blobs: [
            Blob(x: 0.68, y: 0.30, radius: 0.46, color: (0.36, 0.20, 0.80), alpha: 0.40),
            Blob(x: 0.25, y: 0.65, radius: 0.52, color: (0.10, 0.35, 0.85), alpha: 0.36),
            Blob(x: 0.85, y: 0.85, radius: 0.42, color: (0.65, 0.20, 0.70), alpha: 0.26),
            Blob(x: 0.10, y: 0.15, radius: 0.38, color: (0.05, 0.50, 0.75), alpha: 0.26),
        ],
        out: "\(dir)/wall-nebula.jpg")
}
