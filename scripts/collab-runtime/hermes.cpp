// The npm hermesc binary only compiles. Run the proof in the matching CocoaPods VM.
#include <hermes/hermes.h>
#include <fstream>
#include <iostream>
#include <sstream>

int main(int argc, char** argv) {
  if (argc != 2) return 2;
  std::ifstream file(argv[1]);
  if (!file) return 2;
  std::stringstream source;
  source << file.rdbuf();
  auto vm = facebook::hermes::makeHermesRuntime();
  try {
    vm->evaluateJavaScript(
        std::make_shared<facebook::jsi::StringBuffer>(source.str()), argv[1]);
  } catch (const std::exception& err) {
    std::cerr << err.what() << std::endl;
    return 1;
  }
}
