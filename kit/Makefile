# Builds the object that replaces the SDK's system call stubs.
# Needs PS5_PAYLOAD_SDK set to the payload SDK directory.

ifndef PS5_PAYLOAD_SDK
$(error set PS5_PAYLOAD_SDK to the payload SDK directory)
endif

all: lib/ps5-syscalls.o

lib/ps5-syscalls.o: src/ps5-syscalls.S
	mkdir -p lib
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -c -o $@ $<

# Read the names and numbers again from the SDK in use. Only needed when
# the SDK changes; the generated file is kept in the repository.
regen:
	python3 src/gen_syscalls.py $(PS5_PAYLOAD_SDK) > src/ps5-syscalls.S

clean:
	rm -f lib/ps5-syscalls.o

.PHONY: all regen clean
