# Builds the object that replaces the SDK's system call stubs, the library
# of functions the SDK declares but does not provide, and the empty
# libraries that stand in for libm, libutil and libkvm.
# Needs PS5_PAYLOAD_SDK set to the payload SDK directory.

ifndef PS5_PAYLOAD_SDK
$(error set PS5_PAYLOAD_SDK to the payload SDK directory)
endif

EMPTY_LIBS = lib/libm.a lib/libutil.a lib/libkvm.a

all: lib/ps5-syscalls.o lib/libps5port.a $(EMPTY_LIBS)

lib/ps5-syscalls.o: src/ps5-syscalls.S
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -c -o $@ $<

lib/libps5port.a: src/ps5-missing.c
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -Wall -O2 -c -o lib/ps5-missing.o $<
	rm -f $@
	$(PS5_PAYLOAD_SDK)/bin/llvm-ar rcs $@ lib/ps5-missing.o

$(EMPTY_LIBS):
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/llvm-ar rcs $@

# Read the names and numbers again from the SDK in use. Only needed when
# the SDK changes; the generated file is kept in the repository.
regen:
	python3 src/gen_syscalls.py $(PS5_PAYLOAD_SDK) > src/ps5-syscalls.S

clean:
	rm -f lib/ps5-syscalls.o lib/ps5-missing.o lib/libps5port.a $(EMPTY_LIBS)

.PHONY: all regen clean
