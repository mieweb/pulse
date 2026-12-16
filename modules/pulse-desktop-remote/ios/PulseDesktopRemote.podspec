Pod::Spec.new do |s|
  s.name = 'PulseDesktopRemote'
  s.version = '0.1.0'
  s.summary = 'Pinned local connections to a paired Pulse Desktop recorder'
  s.author = 'Pulse'
  s.homepage = 'https://github.com/mieweb/pulse'
  s.platform = :ios, '16.4'
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
