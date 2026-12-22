// Prints, as JSON, the Mac's default output device and the apps that are using a microphone right now:
// {"output":{"name":"AirPods Pro","transport":"bluetooth"},"mic":[{"bundle":"com.google.Chrome.helper","name":"Google Chrome"}]}
// chibi-voice reads it to decide whether to play a readout by itself. It reads CoreAudio's process list (macOS 14.2+),
// which needs no permission, and never records audio.
import AppKit
import CoreAudio
import Foundation

let system = AudioObjectID(kAudioObjectSystemObject)

func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

func uint32(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
    var addr = address(selector)
    var value: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    return AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &value) == noErr ? value : nil
}

func objects(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> [AudioObjectID] {
    var addr = address(selector)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(object, &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(object, &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids
}

func string(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
    var addr = address(selector)
    var value: Unmanaged<CFString>? = nil
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    let status = withUnsafeMutablePointer(to: &value) { AudioObjectGetPropertyData(object, &addr, 0, nil, &size, $0) }
    guard status == noErr, let result = value else { return nil }
    return result.takeRetainedValue() as String
}

func transport(_ type: UInt32) -> String {
    switch type {
    case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return "bluetooth"
    case kAudioDeviceTransportTypeBuiltIn: return "builtin"
    case kAudioDeviceTransportTypeUSB: return "usb"
    case kAudioDeviceTransportTypeHDMI: return "hdmi"
    case kAudioDeviceTransportTypeDisplayPort: return "displayport"
    case kAudioDeviceTransportTypeAirPlay: return "airplay"
    case kAudioDeviceTransportTypeThunderbolt: return "thunderbolt"
    case kAudioDeviceTransportTypeVirtual: return "virtual"
    case kAudioDeviceTransportTypeAggregate: return "aggregate"
    default: return "other"
    }
}

// A helper process (com.google.Chrome.helper) is named after the app in the Dock whose bundle ID it extends,
// and after any running process with its bundle ID when no such app runs.
let running = NSWorkspace.shared.runningApplications.compactMap { app -> (id: String, name: String, regular: Bool)? in
    guard let id = app.bundleIdentifier, let name = app.localizedName else { return nil }
    return (id, name, app.activationPolicy == .regular)
}
func appName(_ bundle: String) -> String {
    let owners = running.filter { bundle == $0.id || bundle.hasPrefix($0.id + ".") }
    let owner = owners.filter { $0.regular }.max { $0.id.count < $1.id.count } ?? owners.max { $0.id.count < $1.id.count }
    return owner?.name ?? bundle
}

var output: Any = NSNull()
if let device = uint32(system, kAudioHardwarePropertyDefaultOutputDevice), device != 0 {
    output = ["name": string(device, kAudioObjectPropertyName) ?? "", "transport": transport(uint32(device, kAudioDevicePropertyTransportType) ?? 0)]
}
var mic: [[String: String]] = []
for process in objects(system, kAudioHardwarePropertyProcessObjectList) where (uint32(process, kAudioProcessPropertyIsRunningInput) ?? 0) != 0 {
    let bundle = string(process, kAudioProcessPropertyBundleID) ?? ""
    mic.append(["bundle": bundle, "name": appName(bundle)])
}
let json = try JSONSerialization.data(withJSONObject: ["output": output, "mic": mic])
FileHandle.standardOutput.write(json)
