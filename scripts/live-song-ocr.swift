// 使い方: ocr <画像フォルダ> <出力 jsonl> [並列]  外には何も送らない (macOS の Vision)
import Foundation
import Vision
import CoreGraphics
import ImageIO
let a=CommandLine.arguments, dir=a[1], out=a[2], par=a.count>3 ? Int(a[3])! : 3
setpriority(PRIO_PROCESS,0,15)
let fs=try! FileManager.default.contentsOfDirectory(atPath:dir).filter{$0.hasSuffix(".jpg")}.sorted()
var res=[String?](repeating:nil,count:fs.count); let lock=NSLock(); var next=0
DispatchQueue.concurrentPerform(iterations:par){_ in
  while true{ lock.lock(); let i=next; next+=1; lock.unlock(); if i>=fs.count{return}
    autoreleasepool{
      let u=URL(fileURLWithPath:dir+"/"+fs[i])
      guard let s=CGImageSourceCreateWithURL(u as CFURL,nil),let im=CGImageSourceCreateImageAtIndex(s,0,nil) else{return}
      let r=VNRecognizeTextRequest(); r.recognitionLevel = .accurate; r.recognitionLanguages=["ja-JP","en-US"]; r.usesLanguageCorrection=false; r.minimumTextHeight=0.03
      try? VNImageRequestHandler(cgImage:im).perform([r])
      let t=(r.results ?? []).compactMap{o->[String:Any]? in guard let c=o.topCandidates(1).first else{return nil}; let b=o.boundingBox; return ["t":c.string,"c":c.confidence,"b":[b.minX,1-b.maxY,b.width,b.height].map{Double(round($0*1000)/1000)}]}
      let d=try! JSONSerialization.data(withJSONObject:["f":fs[i],"r":t]); lock.lock(); res[i]=String(data:d,encoding:.utf8); lock.unlock()
    } } }
try! res.compactMap{$0}.joined(separator:"\n").write(toFile:out,atomically:true,encoding:.utf8)
