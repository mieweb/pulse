Pod::Spec.new do |s|
  s.name             = 'PulseCalloutDetector'
  s.version          = '1.0.0'
  s.summary          = 'Analyze a tapped video target for callout timing and spotlight tracking.'
  s.author           = 'Pulse'
  s.homepage         = 'https://github.com/mieweb/pulse'
  s.source           = { git: '' }
  s.platform         = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files     = '*.{swift,h,mm}'
  s.public_header_files = 'SpotlightTracker.h'
  s.pod_target_xcconfig = { 'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17' }
end
