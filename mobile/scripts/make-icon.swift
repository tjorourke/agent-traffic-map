// Draws the app icon: three stops on a line (agents, the gateway, what they call)
// in the app's own colours. Run from mobile/:  swift scripts/make-icon.swift
import AppKit

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: a)
}

enum Style { case full, foreground, mono }

func draw(_ style: Style, size: Int, to path: String) {
    let s = CGFloat(size)
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    if style == .full {
        let g = CGGradient(colorsSpace: nil, colors: [rgb(0x232a3d), rgb(0x141517)] as CFArray, locations: [0, 1])!
        ctx.drawLinearGradient(g, start: CGPoint(x: 0, y: s), end: CGPoint(x: s * 0.9, y: s * 0.1), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        let glow = CGGradient(colorsSpace: nil, colors: [rgb(0x56b85b, 0.22), rgb(0x56b85b, 0)] as CFArray, locations: [0, 1])!
        ctx.drawRadialGradient(glow, startCenter: CGPoint(x: s / 2, y: s / 2), startRadius: 0, endCenter: CGPoint(x: s / 2, y: s / 2), endRadius: s * 0.42, options: [])
    }
    // Android crops the foreground to its middle two thirds, so that drawing is smaller.
    let k: CGFloat = style == .full ? 1 : 0.62
    let mid = CGPoint(x: s / 2, y: s / 2)
    let span = s * 0.30 * k, ring = s * 0.150 * k, dot = s * 0.062 * k, line = s * 0.034 * k
    let white = rgb(0xffffff)
    let (purple, green, blue, track) = style == .mono ? (white, white, white, white) : (rgb(0xc4a1fd), rgb(0x56b85b), rgb(0x20b7f3), rgb(0x5a6070))

    ctx.setLineCap(.round)
    ctx.setLineWidth(line)
    ctx.setStrokeColor(track)
    ctx.move(to: CGPoint(x: mid.x - span, y: mid.y))
    ctx.addLine(to: CGPoint(x: mid.x - ring, y: mid.y))
    ctx.move(to: CGPoint(x: mid.x + ring, y: mid.y))
    ctx.addLine(to: CGPoint(x: mid.x + span, y: mid.y))
    ctx.strokePath()

    ctx.setStrokeColor(green)
    ctx.setLineWidth(line * 1.5)
    ctx.strokeEllipse(in: CGRect(x: mid.x - ring, y: mid.y - ring, width: ring * 2, height: ring * 2))
    // A call on its way through.
    ctx.setFillColor(style == .mono ? white : rgb(0xf4f5f6))
    ctx.fillEllipse(in: CGRect(x: mid.x - dot * 0.8, y: mid.y - dot * 0.8, width: dot * 1.6, height: dot * 1.6))

    for (x, c) in [(mid.x - span, purple), (mid.x + span, blue)] {
        ctx.setFillColor(c)
        ctx.fillEllipse(in: CGRect(x: x - dot, y: mid.y - dot, width: dot * 2, height: dot * 2))
    }
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
    print(path)
}

draw(.full, size: 1024, to: "assets/icon.png")
draw(.full, size: 1024, to: "assets/splash-icon.png")
draw(.full, size: 48, to: "assets/favicon.png")
draw(.foreground, size: 1024, to: "assets/android-icon-foreground.png")
draw(.mono, size: 1024, to: "assets/android-icon-monochrome.png")
