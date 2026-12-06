@ Minimal startup shared by both CPUs: system mode, IRQs off, stack, zeroed .bss, main().
.section .text.start, "ax"
.global _start
.arm
_start:
    mov r0, #0xDF
    msr cpsr_c, r0
    ldr sp, =__stack_top
    ldr r0, =__bss_start
    ldr r1, =__bss_end
    mov r2, #0
1:  cmp r0, r1
    strlo r2, [r0], #4
    blo 1b
    bl main
2:  b 2b
