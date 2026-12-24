# Builds the object that replaces the SDK's system call stubs, the object
# with the lock around memory mapping and library loading, the allocator
# (mimalloc and the object that sends malloc and friends to it), the
# object that reports where a fault happened and the one that counts the
# separate pieces of mapped memory (both linked only on request), the
# library of functions the SDK declares but does not provide, and the empty
# libraries that stand in for libm, libutil and libkvm.
# Needs PS5_PAYLOAD_SDK set to the payload SDK directory, and the mimalloc
# source in MIMALLOC_DIR (./get-mimalloc.sh downloads it there).

ifndef PS5_PAYLOAD_SDK
$(error set PS5_PAYLOAD_SDK to the payload SDK directory)
endif

EMPTY_LIBS = lib/libm.a lib/libutil.a lib/libkvm.a

MIMALLOC_DIR ?= third_party/mimalloc-2.5.6

# MI_TLS_PTHREAD: see src/ps5-malloc.c. MI_PRIM_THREAD_ID: mimalloc tells
# threads apart by the thread pointer register, which reads as zero on the
# console, so it is given pthread_self() instead. MI_MAX_ALIGN_SIZE: every
# block of 32 bytes or more is aligned to 32, which the compiler for this
# target takes for granted (see src/ps5-malloc.c). The reserve is the
# address space mimalloc takes from the system at a time, in KiB: 256 MiB
# instead of its usual 1 GiB, because a program on the console has about
# 6.8 GiB of address space for everything it maps.
MIMALLOC_FLAGS = -O2 -DNDEBUG -DMI_TLS_PTHREAD '-DMI_PRIM_THREAD_ID=(uintptr_t)pthread_self' \
	-DMI_MAX_ALIGN_SIZE=32 '-DMI_DEFAULT_ARENA_RESERVE=256L*1024L' $(MIMALLOC_EXTRA)

all: lib/ps5-syscalls.o lib/ps5-vmlock.o lib/ps5-malloc.o lib/mimalloc.o lib/ps5-fault.o lib/ps5-vmtrack.o lib/libps5port.a $(EMPTY_LIBS)

lib/ps5-syscalls.o: src/ps5-syscalls.S
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -c -o $@ $<

lib/ps5-vmlock.o: src/ps5-vmlock.c
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -Wall -Werror=implicit-function-declaration -O2 -c -o $@ $<

$(MIMALLOC_DIR)/src/static.c:
	@echo "mimalloc source not found in $(MIMALLOC_DIR): run ./get-mimalloc.sh" >&2
	@false

# Depends on this file too: its settings are all in MIMALLOC_FLAGS above.
lib/mimalloc.o: $(MIMALLOC_DIR)/src/static.c Makefile
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang $(MIMALLOC_FLAGS) -Wall -Werror=implicit-function-declaration -I $(MIMALLOC_DIR)/include -c -o $@ $<

lib/ps5-malloc.o: src/ps5-malloc.c $(MIMALLOC_DIR)/src/static.c
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -Wall -Werror=implicit-function-declaration -O2 -I $(MIMALLOC_DIR)/include -c -o $@ $<

lib/ps5-fault.o: src/ps5-fault.c
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -Wall -Werror=implicit-function-declaration -O2 -c -o $@ $<

lib/ps5-vmtrack.o: src/ps5-vmtrack.c
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -Wall -Werror=implicit-function-declaration -O2 -c -o $@ $<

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
	rm -f lib/ps5-syscalls.o lib/ps5-vmlock.o lib/ps5-malloc.o lib/mimalloc.o lib/ps5-fault.o lib/ps5-vmtrack.o lib/ps5-missing.o lib/libps5port.a $(EMPTY_LIBS)

.PHONY: all regen clean
