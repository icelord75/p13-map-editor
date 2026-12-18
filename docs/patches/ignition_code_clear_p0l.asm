; P0L (Accord F20, OKI M66911): clear trouble codes after N ignition cycles without engine start (N = 3..10),
; the same patch as patches/ignition_code_clear.asm for P13, moved to P0L.
; Assemble with asm662 -m 66911. This file is the G50 build; for G10 change the three EQUs marked G10.
;
; Hook sites (stock -> patched):
;   boot  G50 0x089B, G10 0x08AD:  C4 3A 0E 57 11 00  RB off(23Ah).6; MOV LRB,#11h  ->  32 00 6C 00 00 00  CAL ccl_boot; NOP x3
;         (P13 had these two instructions moved into a subroutine at 0x6EEB and hooked its CAL at 0x090A; P0L has them inline,
;         so ccl_boot executes them itself before returning. Right after the site the stock code reloads A, DP and USP;
;         nothing jumps to the bytes in between. 0xFA, the reset code, is already valid here: 0 on a real power-on.)
;   run   G50 0x0FEF, G10 0x0FCD:  03 9A 10 / 03 81 10  J 0x109A / J 0x1081  ->  03 29 6C  J ccl_run   (main loop, engine rotating)
;
; State byte 0x364: in 0x300-0x36D, the area P0L keeps on a warm start (the start-up clear skips it, 0x08D7-0x08EF); outside
; the backup checksums (0x330-0x333 -> 0x334, 0x338-0x35D -> 0x362) and not referenced by the code of either build.
; (P13 uses 0x337, which P0L does use.) Not cleared on a cold start: after the battery is reconnected the count may start
; anywhere, which costs at most one early clear - and a cold start loses the stored codes anyway.
;   bits 0-3  consecutive ignition cycles without engine rotation
;   bit 7     engine rotated during this ignition cycle
; On the power-on after N cycles without rotation the stock "clear trouble codes" routine runs (G50 0x4941, G10 0x4B3A,
; = 0x4C9C of P13), with LRB = 0x78 as its own caller has it (page 0x300 for its off(336h)).
; Code 0x6C00-0x6C33: FF in both builds and not referenced (free 0x6834-0x7BEF / 0x7B4F; the mailbox uses 0x6900-0x6BFF).

CCL_CLEAR       EQU     04941h          ; G10: 04B3Ah
CCL_RUNJ        EQU     0109ah          ; G10: 01081h
CCL_STATE       EQU     00364h

                org 089bh               ; G10: 08adh
                CAL     ccl_boot
                NOP
                NOP
                NOP

                org 0fefh               ; G10: 0fcdh
                J       ccl_run

                org 06c00h
ccl_boot:       LB      A, 0fah          ; reset code: 0 = real power-on
                JNE     ccl_done
                MOV     DP, #CCL_STATE
                LB      A, [DP]
                MB      C, ACC.7         ; engine rotated in the previous cycle?
                JLT     ccl_zero
                ANDB    A, #00fh
                ADDB    A, #001h
                CMPB    A, #003h         ; N: operand byte at 0x6C12, 3..10 (the editor sets it)
                JLT     ccl_store
                PUSHS   LRB
                MOV     LRB, #00078h
                CAL     CCL_CLEAR        ; stock "clear trouble codes"
                POPS    LRB
ccl_zero:       CLRB    A
ccl_store:      MOV     DP, #CCL_STATE
                STB     A, [DP]
ccl_done:       DB      0c4h, 03ah, 00eh ; RB off(23Ah).6   (the two stock instructions of the boot site)
                DB      057h, 011h, 000h ; MOV LRB, #0011h
                RT
ccl_run:        PUSHS   LRB
                MOV     LRB, #00078h
                SB      off(CCL_STATE).7 ; engine rotated in this cycle
                POPS    LRB
                J       CCL_RUNJ         ; the stock jump target
