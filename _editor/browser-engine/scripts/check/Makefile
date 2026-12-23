# The check's window, against an engine unpacked in ENGINE. Everything it makes goes to BUILD.
#   make -C scripts/check ENGINE=<engine folder> BUILD=<folder>
SOURCES := $(shell find $(ENGINE)/libcef_dll -name '*.cc')
OBJECTS := $(patsubst $(ENGINE)/libcef_dll/%.cc,$(BUILD)/obj/%.o,$(SOURCES)) $(BUILD)/obj/host.o
FLAGS := -std=c++20 -O0 -w -fno-exceptions -fno-rtti -DNDEBUG -DWRAPPING_CEF_SHARED -I$(ENGINE)

$(BUILD)/app/host: $(OBJECTS)
	@mkdir -p $(@D)
	@cp -r $(ENGINE)/Release/. $(ENGINE)/Resources/. $(@D)/
	@$(CXX) $^ -o $@ -L$(ENGINE)/Release -lcef -Wl,-rpath,'$$ORIGIN' -Wl,--allow-shlib-undefined

$(BUILD)/obj/host.o: host.cc
	@mkdir -p $(@D)
	@$(CXX) $(FLAGS) -c $< -o $@

$(BUILD)/obj/%.o: $(ENGINE)/libcef_dll/%.cc
	@mkdir -p $(@D)
	@$(CXX) $(FLAGS) -c $< -o $@
