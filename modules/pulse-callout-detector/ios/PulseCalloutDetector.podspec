Pod::Spec.new do |s|
  s.name             = 'PulseCalloutDetector'
  s.version          = '1.0.0'
  s.summary          = 'Detect when a tapped detail leaves a fixed position in a video.'
  s.author           = 'Pulse'
  s.homepage         = 'https://github.com/mieweb/pulse'
  s.source           = { git: '' }
  s.platform         = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files     = '*.swift'
end
