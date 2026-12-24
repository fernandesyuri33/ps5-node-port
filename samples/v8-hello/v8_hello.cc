// First V8 program for the console: start the engine, run a few scripts
// in one isolate, print what each returns. No files, no network, no
// other process. Prints a line before each stage so a crash shows where.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <memory>

#include "libplatform/libplatform.h"
#include "v8.h"

static void stage(const char* s) {
  printf("stage: %s\n", s);
  fflush(stdout);
}

static bool run(v8::Isolate* isolate, v8::Local<v8::Context> context,
                const char* label, const char* source) {
  v8::HandleScope scope(isolate);
  v8::TryCatch try_catch(isolate);
  v8::Local<v8::String> text =
      v8::String::NewFromUtf8(isolate, source).ToLocalChecked();
  v8::Local<v8::Script> script;
  v8::Local<v8::Value> result;
  if (!v8::Script::Compile(context, text).ToLocal(&script) ||
      !script->Run(context).ToLocal(&result)) {
    v8::String::Utf8Value err(isolate, try_catch.Exception());
    printf("%-12s THREW %s\n", label, *err ? *err : "?");
    fflush(stdout);
    return false;
  }
  v8::String::Utf8Value out(isolate, result);
  printf("%-12s %s\n", label, *out ? *out : "?");
  fflush(stdout);
  return true;
}

int main(int argc, char** argv) {
  stage("start");
  printf("page size    %ld\n", sysconf(_SC_PAGESIZE));
  printf("v8 version   %s\n", v8::V8::GetVersion());

  // Flags come from the environment so one binary serves several runs.
  // V8_HELLO_FLAGS="--jitless" keeps V8 from writing machine code.
  const char* flags = getenv("V8_HELLO_FLAGS");
  if (flags == nullptr) flags = V8_HELLO_DEFAULT_FLAGS;
  printf("flags        %s\n", *flags ? flags : "(none)");
  if (*flags) v8::V8::SetFlagsFromString(flags, strlen(flags));

  stage("platform");
  std::unique_ptr<v8::Platform> platform =
      v8::platform::NewDefaultPlatform(2);
  v8::V8::InitializePlatform(platform.get());
  stage("initialize");
  v8::V8::Initialize();

  stage("isolate");
  v8::Isolate::CreateParams params;
  params.array_buffer_allocator =
      v8::ArrayBuffer::Allocator::NewDefaultAllocator();
  v8::Isolate* isolate = v8::Isolate::New(params);
  int failed = 0;
  {
    v8::Isolate::Scope isolate_scope(isolate);
    v8::HandleScope handle_scope(isolate);
    stage("context");
    v8::Local<v8::Context> context = v8::Context::New(isolate);
    v8::Context::Scope context_scope(context);

    stage("scripts");
    failed += !run(isolate, context, "add", "1 + 1");
    failed += !run(isolate, context, "string",
                   "'Hello' + ', ' + 'PS5'.toLowerCase()");
    failed += !run(isolate, context, "json",
                   "JSON.stringify({a: [1, 2, 3].map(x => x * 2)})");
    failed += !run(isolate, context, "regexp",
                   "/(\\d+)-(\\d+)/.exec('ab 12-34')[2]");
    // Long enough for the optimizing compilers to kick in.
    failed += !run(isolate, context, "loop",
                   "function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }"
                   "var t = Date.now(); var r = fib(30);"
                   "r + ' in ' + (Date.now() - t) + ' ms'");
    failed += !run(isolate, context, "alloc",
                   "var a = []; for (var i = 0; i < 200000; i++) a.push({i: i, s: 'x' + i});"
                   "a.length + ' objects'");
    failed += !run(isolate, context, "bigint", "(2n ** 100n).toString()");
    failed += !run(isolate, context, "typed",
                   "new Float64Array(1 << 20).fill(1.5).reduce((a, b) => a + b)");
    failed += !run(isolate, context, "date", "typeof new Date().toISOString()");
    // The smallest WebAssembly module: exports add(a, b).
    failed += !run(isolate, context, "wasm",
                   "var b = new Uint8Array([0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,"
                   "3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]);"
                   "new WebAssembly.Instance(new WebAssembly.Module(b)).exports.add(40, 2)");
    stage("heap");
    v8::HeapStatistics hs;
    isolate->GetHeapStatistics(&hs);
    printf("heap used    %zu KiB of %zu KiB, limit %zu MiB\n",
           hs.used_heap_size() / 1024, hs.total_heap_size() / 1024,
           hs.heap_size_limit() / (1024 * 1024));
  }
  stage("dispose");
  isolate->Dispose();
  v8::V8::Dispose();
  v8::V8::DisposePlatform();
  delete params.array_buffer_allocator;
  printf("done, %d failed\n", failed);
  return failed ? 1 : 0;
}
