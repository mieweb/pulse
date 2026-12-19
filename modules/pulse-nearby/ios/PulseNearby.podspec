Pod::Spec.new do |s|
  s.name             = 'PulseNearby'
  s.version          = '1.0.0'
  s.summary          = 'Authenticated nearby Pulse editing on Apple devices.'
  s.author           = 'Pulse'
  s.homepage         = 'https://github.com/mieweb/pulse'
  s.source           = { git: '' }
  s.platform         = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks       = 'Network', 'Security'
  s.source_files     = '*.swift'
end
