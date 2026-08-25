import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import Foundation

let size = 1024
guard let ctx = CGContext(
    data: nil,
    width: size, height: size,
    bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else { fatalError("no context") }

let full = CGRect(x: 0, y: 0, width: size, height: size)

ctx.setFillColor(CGColor(red: 0.043, green: 0.055, blue: 0.071, alpha: 1))
ctx.fill(full)

let margin = CGFloat(84)
let cardRect = CGRect(x: margin, y: margin, width: CGFloat(size) - 2 * margin, height: CGFloat(size) - 2 * margin)
let radius = cardRect.width * 0.22
let card = CGPath(roundedRect: cardRect, cornerWidth: radius, cornerHeight: radius, transform: nil)
ctx.addPath(card)
ctx.clip()

let colors = [
    CGColor(red: 0.165, green: 0.220, blue: 0.302, alpha: 1),
    CGColor(red: 0.055, green: 0.086, blue: 0.125, alpha: 1),
] as CFArray
let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!, colors: colors, locations: [0, 1])!
ctx.drawLinearGradient(gradient, start: CGPoint(x: cardRect.minX, y: cardRect.maxY), end: CGPoint(x: cardRect.maxX, y: cardRect.minY), options: [])

let strokeColor = CGColor(red: 0.85, green: 0.90, blue: 0.96, alpha: 1)
ctx.setStrokeColor(strokeColor)
ctx.setLineWidth(74)
ctx.setLineCap(.round)
ctx.setLineJoin(.round)

let cx = cardRect.midX - cardRect.width * 0.06
let cy = cardRect.midY + cardRect.height * 0.02
let arm = cardRect.width * 0.155

ctx.beginPath()
ctx.move(to: CGPoint(x: cx - arm, y: cy + arm * 0.78))
ctx.addLine(to: CGPoint(x: cx + arm * 0.55, y: cy - arm * 0.05))
ctx.addLine(to: CGPoint(x: cx - arm, y: cy - arm * 0.88))
ctx.strokePath()

let uw = cardRect.width * 0.34
let uh = CGFloat(64)
let ux = cx + cardRect.width * 0.02
let uy = cy - arm * 0.88 - uh / 2
ctx.setFillColor(strokeColor)
ctx.fill(CGRect(x: ux, y: uy, width: uw, height: uh))

ctx.setStrokeColor(CGColor(red: 0.373, green: 0.549, blue: 1.0, alpha: 1))
ctx.setLineWidth(10)
ctx.resetClip()
ctx.addPath(CGPath(roundedRect: cardRect.insetBy(dx: 5, dy: 5), cornerWidth: radius - 5, cornerHeight: radius - 5, transform: nil))
ctx.strokePath()

guard let image = ctx.makeImage() else { fatalError("no image") }

let outURL = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png")
let dest = CGImageDestinationCreateWithURL(outURL as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, image, nil)
CGImageDestinationFinalize(dest)
print("written \(outURL.path)")
