Pod::Spec.new do |s|
  s.name             = 'PulseCameraCapture'
  s.version          = '1.0.0'
  s.summary          = 'System camera controls and Lock Screen recording import for Pulse.'
  s.author           = 'Pulse'
  s.homepage         = 'https://github.com/mieweb/pulse'
  s.source           = { git: '' }
  s.platform         = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.weak_frameworks  = 'LockedCameraCapture'
  s.source_files     = '*.swift'
end
