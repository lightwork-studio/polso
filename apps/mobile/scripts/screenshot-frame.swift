// Sets each captured screen in a phone frame under its caption, as an App Store screenshot.
// swift scripts/screenshot-frame.swift <store/screenshots.json> <captured dir> <output dir>
// The captured dir holds <scene>.png, taken with simctl's black mask; the output is 1320 x 2868.
import AppKit
import Foundation

struct Shot: Decodable {
  let file: String
  let scene: String
  let kicker: String
  let title: String
  let text: String
}

struct Captions: Decodable {
  let screenshots: [Shot]
}

let args = CommandLine.arguments
guard args.count == 4 else {
  FileHandle.standardError.write("usage: screenshot-frame.swift <captions.json> <captured> <out>\n".data(using: .utf8)!)
  exit(2)
}
let captions = try JSONDecoder().decode(
  Captions.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
let capturedDir = URL(fileURLWithPath: args[2])
let outDir = URL(fileURLWithPath: args[3])
try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

// Apple's 6.9-inch display.
let width = 1320
let height = 2868
let margin: CGFloat = 92

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> NSColor {
  NSColor(
    srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
    blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
}

// The app's light palette: warm paper, ink, the icon's red.
let paper = color(0xF3F1ED)
let ink = color(0x1A1A1E)
let muted = color(0x5E5A53)
let brand = color(0xD23C2E)
let bezel = color(0x1A1A1E)

func paragraph(lineHeight: CGFloat) -> NSParagraphStyle {
  let style = NSMutableParagraphStyle()
  style.minimumLineHeight = lineHeight
  style.maximumLineHeight = lineHeight
  style.lineBreakMode = .byWordWrapping
  return style
}

/// The title in a size where its widest line fits, with its final full stop in brand red.
func titleText(_ title: String, maxWidth: CGFloat) -> NSAttributedString {
  var size: CGFloat = 150
  while true {
    let font = NSFont.systemFont(ofSize: size, weight: .bold)
    let attributes: [NSAttributedString.Key: Any] = [
      .font: font, .foregroundColor: ink, .kern: -size * 0.022,
      .paragraphStyle: paragraph(lineHeight: size * 1.0),
    ]
    let widest = title.split(separator: "\n").map {
      NSAttributedString(string: String($0), attributes: attributes).size().width
    }.max() ?? 0
    if widest <= maxWidth || size <= 90 {
      let text = NSMutableAttributedString(string: title, attributes: attributes)
      if title.hasSuffix(".") {
        text.addAttribute(
          .foregroundColor, value: brand, range: NSRange(location: text.length - 1, length: 1))
      }
      return text
    }
    size -= 4
  }
}

func render(_ shot: Shot) throws {
  let capturedURL = capturedDir.appendingPathComponent("\(shot.scene).png")
  guard let screen = NSImage(contentsOf: capturedURL) else {
    throw NSError(domain: "frame", code: 1, userInfo: [NSLocalizedDescriptionKey: "No capture at \(capturedURL.path)"])
  }

  guard
    let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0)
  else { throw NSError(domain: "frame", code: 2) }
  rep.size = NSSize(width: width, height: height)
  let context = NSGraphicsContext(bitmapImageRep: rep)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = context
  // Top-left origin, like the layout below.
  let flipped = NSGraphicsContext(cgContext: context.cgContext, flipped: true)
  context.cgContext.translateBy(x: 0, y: CGFloat(height))
  context.cgContext.scaleBy(x: 1, y: -1)
  NSGraphicsContext.current = flipped

  paper.setFill()
  NSRect(x: 0, y: 0, width: width, height: height).fill()

  let textWidth = CGFloat(width) - margin * 2

  // Kicker: a red dot, then small spaced capitals.
  let dot: CGFloat = 26
  brand.setFill()
  NSBezierPath(ovalIn: NSRect(x: margin, y: 178 - dot / 2, width: dot, height: dot)).fill()
  let kicker = NSAttributedString(
    string: shot.kicker.uppercased(),
    attributes: [
      .font: NSFont.monospacedSystemFont(ofSize: 38, weight: .medium),
      .foregroundColor: muted, .kern: 7,
    ])
  let kickerSize = kicker.size()
  kicker.draw(at: NSPoint(x: margin + dot + 26, y: 178 - kickerSize.height / 2))

  // Title.
  let title = titleText(shot.title, maxWidth: textWidth)
  let titleRect = title.boundingRect(
    with: NSSize(width: textWidth, height: 1000), options: [.usesLineFragmentOrigin])
  title.draw(
    with: NSRect(x: margin, y: 250, width: textWidth, height: ceil(titleRect.height)),
    options: [.usesLineFragmentOrigin])
  let titleBottom = 250 + ceil(titleRect.height)

  // Line under the title.
  let text = NSAttributedString(
    string: shot.text,
    attributes: [
      .font: NSFont.systemFont(ofSize: 46, weight: .regular), .foregroundColor: muted,
      .paragraphStyle: paragraph(lineHeight: 64),
    ])
  let textRect = text.boundingRect(
    with: NSSize(width: textWidth - 40, height: 1000), options: [.usesLineFragmentOrigin])
  text.draw(
    with: NSRect(x: margin, y: titleBottom + 44, width: textWidth - 40, height: ceil(textRect.height)),
    options: [.usesLineFragmentOrigin])
  let textBottom = titleBottom + 44 + ceil(textRect.height)

  // The phone: a dark bezel around the whole screen, as large as fits under the caption.
  let phoneTop = max(textBottom + 80, 760)
  let room = CGFloat(height) - phoneTop - 90
  let aspect = screen.size.height / screen.size.width
  let phoneWidth = min(1040, room / (0.95 * aspect + 0.05))
  let border = phoneWidth * 0.025
  let screenWidth = phoneWidth - border * 2
  let screenHeight = screenWidth * aspect
  let phone = NSRect(
    x: (CGFloat(width) - phoneWidth) / 2, y: phoneTop, width: phoneWidth,
    height: screenHeight + border * 2)
  // The screen's own corners, as simctl's mask draws them, with the bezel's around them.
  let innerRadius = screenWidth * 0.125
  let outerRadius = innerRadius + border
  let phonePath = NSBezierPath(roundedRect: phone, xRadius: outerRadius, yRadius: outerRadius)

  NSGraphicsContext.saveGraphicsState()
  let shadow = NSShadow()
  shadow.shadowColor = color(0x000000, 0.22)
  shadow.shadowBlurRadius = 70
  shadow.shadowOffset = NSSize(width: 0, height: -24)
  shadow.set()
  bezel.setFill()
  phonePath.fill()
  NSGraphicsContext.restoreGraphicsState()

  let screenRect = phone.insetBy(dx: border, dy: border)
  NSGraphicsContext.saveGraphicsState()
  NSBezierPath(roundedRect: screenRect, xRadius: innerRadius, yRadius: innerRadius).addClip()
  screen.draw(
    in: screenRect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true,
    hints: [.interpolation: NSImageInterpolation.high])
  NSGraphicsContext.restoreGraphicsState()

  NSGraphicsContext.restoreGraphicsState()

  // App Store Connect refuses screenshots with an alpha channel: write opaque RGB.
  guard let cgImage = rep.cgImage,
    let opaque = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { throw NSError(domain: "frame", code: 3) }
  opaque.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
  let out = NSBitmapImageRep(cgImage: opaque.makeImage()!)
  guard let png = out.representation(using: .png, properties: [:]) else {
    throw NSError(domain: "frame", code: 4)
  }
  try png.write(to: outDir.appendingPathComponent(shot.file))
  print("Framed \(shot.file)")
}

for shot in captions.screenshots {
  try render(shot)
}
