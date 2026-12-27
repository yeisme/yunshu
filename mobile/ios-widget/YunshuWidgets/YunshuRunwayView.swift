import SwiftUI

struct YunshuRunwayView: View {
    let usedBp: Int
    let monthElapsedBp: Int
    let height: CGFloat
    var tone: String = "accent"
    var empty: Bool = false
    var masked: Bool = false

    private var fillColor: Color {
        if empty || masked { return YunshuPalette.track }
        switch tone {
        case "over": return YunshuPalette.negative
        case "warning": return YunshuPalette.warning
        case "accent": return YunshuPalette.accent
        default: return YunshuPalette.track
        }
    }

    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            let fill = empty ? 0 : min(1, max(0, CGFloat(usedBp) / 10000))
            let elapsed = min(1, max(0, CGFloat(monthElapsedBp) / 10000))
            ZStack(alignment: .leading) {
                Capsule().fill(YunshuPalette.track).frame(height: height)
                ForEach([0.25, 0.5, 0.75], id: \.self) { tick in
                    Rectangle()
                        .fill(YunshuPalette.hairline)
                        .frame(width: 1, height: height / 2)
                        .offset(x: width * tick - 0.5)
                }
                if fill > 0 {
                    Capsule()
                        .fill(fillColor)
                        .frame(width: max(height, width * fill), height: height)
                }
                if monthElapsedBp > 0 && monthElapsedBp < 10000 {
                    Rectangle()
                        .fill(YunshuPalette.cursorHalo)
                        .frame(width: 5, height: height + 8)
                        .offset(x: width * elapsed - 2.5)
                    Rectangle()
                        .fill(YunshuPalette.cursor)
                        .frame(width: 2, height: height + 8)
                        .offset(x: width * elapsed - 1)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
        .frame(height: height + 8)
    }
}
