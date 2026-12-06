ENTRY(_start)
SECTIONS {
    . = __load_addr;
    .text : { *(.text.start) *(.text*) *(.rodata*) *(.data*) }
    . = ALIGN(4);
    __bss_start = .;
    .bss : { *(.bss*) *(COMMON) }
    . = ALIGN(4);
    __bss_end = .;
    /DISCARD/ : { *(.ARM.exidx*) *(.comment) }
}
