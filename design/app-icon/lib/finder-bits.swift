// Finder 背景图所需的两样系统数据，以及对手写 alias 的系统级验证。只在 macOS 上由 style-dmg.mjs 调用。
//
//   swift finder-bits.swift bookmark <文件>                  → 把该文件的 bookmark 数据（pBBk 用）写到 stdout
//   swift finder-bits.swift resolve-alias <alias 记录文件>   → 让系统 Alias Manager 解析，打印解析出的路径
//   swift finder-bits.swift resolve-bookmark <bookmark 文件> → 同上，针对 bookmark
//   swift finder-bits.swift volume-info <路径>               → 打印该路径所在卷的名称、创建时间（Unix 秒）、UUID
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(1)
}

let args = CommandLine.arguments
guard args.count == 3 else { fail("usage: finder-bits.swift bookmark|resolve-alias|resolve-bookmark <path>") }
let path = args[2]

switch args[1] {
case "bookmark":
    do {
        let data = try URL(fileURLWithPath: path).bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        FileHandle.standardOutput.write(data)
    } catch {
        fail("bookmarkData failed: \(error)")
    }

case "resolve-alias":
    guard let raw = FileManager.default.contents(atPath: path) else { fail("cannot read \(path)") }
    guard let bm = CFURLCreateBookmarkDataFromAliasRecord(kCFAllocatorDefault, raw as CFData)?.takeRetainedValue() else {
        fail("系统无法把这段数据当作 alias record 解析")
    }
    var stale = false
    do {
        let url = try URL(resolvingBookmarkData: bm as Data, options: [.withoutUI, .withoutMounting], relativeTo: nil, bookmarkDataIsStale: &stale)
        print(url.path)
    } catch {
        fail("解析 alias 失败：\(error)")
    }

case "volume-info":
    let keys: Set<URLResourceKey> = [.volumeNameKey, .volumeCreationDateKey, .volumeUUIDStringKey]
    guard let v = try? URL(fileURLWithPath: path).resourceValues(forKeys: keys) else { fail("cannot read volume info of \(path)") }
    print("name=\(v.volumeName ?? "")")
    print("date=\(Int(v.volumeCreationDate?.timeIntervalSince1970 ?? 0))")
    print("uuid=\(v.volumeUUIDString ?? "")")

case "dump-alias":
    // 系统把 alias 里的哪些字段读成了什么（调试用）
    guard let raw = FileManager.default.contents(atPath: path) else { fail("cannot read \(path)") }
    guard let bm = CFURLCreateBookmarkDataFromAliasRecord(kCFAllocatorDefault, raw as CFData)?.takeRetainedValue() else { fail("not an alias record") }
    let keys: [URLResourceKey] = [.pathKey, .nameKey, .volumeNameKey, .volumeURLKey, .volumeCreationDateKey, .creationDateKey, .fileResourceIdentifierKey, .volumeUUIDStringKey]
    let vals = URL.resourceValues(forKeys: Set(keys), fromBookmarkData: bm as Data)
    print("path:", vals?.path ?? "nil")
    print("name:", vals?.name ?? "nil")
    print("volumeName:", vals?.volumeName ?? "nil")
    print("volumeURL:", vals?.volume?.path ?? "nil")
    print("volumeCreationDate:", vals?.volumeCreationDate.map { "\($0)" } ?? "nil")
    print("creationDate:", vals?.creationDate.map { "\($0)" } ?? "nil")

case "resolve-bookmark":
    guard let raw = FileManager.default.contents(atPath: path) else { fail("cannot read \(path)") }
    var stale = false
    do {
        let url = try URL(resolvingBookmarkData: raw, options: [.withoutUI, .withoutMounting], relativeTo: nil, bookmarkDataIsStale: &stale)
        print(url.path)
    } catch {
        fail("解析 bookmark 失败：\(error)")
    }

default:
    fail("unknown command \(args[1])")
}
