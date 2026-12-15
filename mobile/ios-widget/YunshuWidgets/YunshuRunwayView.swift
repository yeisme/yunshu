import SwiftUI

struct YunshuRunwayView: View {
    let usedBp: Int
    let monthElapsedBp: Int
    let height: CGFloat
    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            let fill = min(1, max(0, CGFloat(usedBp) / 10000))
            let elapsed = min(1, max(0, CGFloat(monthElapsedBp) / 10000))
            ZStack(alignment: .leading) {
                Capsule().fill(YunshuPalette.track)
                ForEach([0.25, 0.5, 0.75], id: \.self) { tick in
                    Rectangle().fill(YunshuPalette.hairline).frame(width: 1, height: height / 2).offset(x: width * tick - 0.5)
                }
                Capsule().fill(YunshuPalette.accent).frame(width: max(fill > 0 ? height : 0, width * fill))
                Rectangle().fill(YunshuPalette.cursorHalo).frame(width: 5, height: height + 8).offset(x: width * elapsed - 2.5)
                Rectangle().fill(YunshuPalette.cursor).frame(width: 2, height: height + 8).offset(x: width * elapsed - 1)
            }
        }.frame(height: height)
    }
}
