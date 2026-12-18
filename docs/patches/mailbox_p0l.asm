; P0L (Accord F20, OKI M66911): the same "mailbox" datalog as patches/mailbox.asm for P13, moved to P0L.
; Assemble with asm662 -m 66911. This file is the G50 build; G10 differs only in the hook address (see below).
;
; Hook site (stock -> patched), the first three of six NOPs at the start of the background loop (P13: 0x0C7E):
;   G50 0x0BEC, G10 0x0BFE:  00 00 00  NOP NOP NOP  ->  32 00 69  CAL mbox
;
; Code 0x6900-0x69D2, read windows 0x6A00-0x6A1F and 0x6B00-0x6BFF: FF in both builds and not referenced by their code
; (free 0x6834-0x7BEF in G50, 0x6834-0x7B4F in G10; 0x6834 itself is a short table, left alone).
; RAM: 0x1CD item number, 0x1CE-0x1CF scratch word: not referenced by the P0L code of either build
; (P13 uses 0x1C9-0x1CB, which P0L does use).
;
; Items: the RAM addresses of the same parameters of the diagnostic table, read from the P0L parameter table 0x7BF0
; (pointer per PID, same in G50 and G10). PID 0x26 (ignition advance) is a subroutine in P0L (0 while 0x21C.5,
; otherwise RAM 0x242), so item 18 reads 0x242 directly.
;   0 3CF PID00   1 3CE PID01   2 3D2 PID08   3 3D3 PID09   4 3D4 PID0B   5 3D5 PID0C   6 3D6 PID0D
;   7 390 PID10 ECT   8 388 PID11 IAT   9 075 PID12 MAP  10 389 PID13 BARO  11 077 PID14 TPS  12 386 PID15 O2
;  13 38D PID17 battery  14 38E PID19 ELD  15 151 PID20 O2 trim  16 3D1 PID24  17 3D0 PID25  18 242 PID26 advance

MB_I            EQU     001cdh          ; item number
MB_W            EQU     001ceh          ; scratch word (even address)
MB_N            EQU     19              ; items
MB_IDXW         EQU     06a00h          ; window of item numbers
MB_VALW         EQU     06b00h          ; window of values

                org 0bech
                CAL     mbox            ; replaces NOP NOP NOP

                org 06900h
mbox:           MOV     DP, #MB_I
                LB      A, [DP]
                ADDB    A, #1
                CMPB    A, #MB_N
                JLT     mb_next
                CLRB    A
mb_next:        STB     A, [DP]          ; i
                MOV     DP, #MB_W
                STB     A, [DP]          ; W = i (high byte 0)
                CLRB    A
                MOV     DP, #MB_W+1
                STB     A, [DP]
                MOV     DP, #MB_W
                MOV     X1, [DP]         ; X1 = i
                LCB     A, MB_IDXW[X1]   ; read 1: 0x6A00 + i
                LCB     A, mb_lo[X1]     ; RAM address of item i, low byte
                STB     A, [DP]
                LCB     A, mb_hi[X1]     ; high byte
                MOV     DP, #MB_W+1
                STB     A, [DP]
                MOV     DP, #MB_W
                L       A, [DP]          ; A = RAM address
                MOV     DP, A
                LB      A, [DP]          ; the value
                MOV     DP, #MB_W
                STB     A, [DP]          ; W = value (high byte 0)
                CLRB    A
                MOV     DP, #MB_W+1
                STB     A, [DP]
                MOV     DP, #MB_W
                MOV     X1, [DP]         ; X1 = value
                LCB     A, MB_VALW[X1]   ; read 2: 0x6B00 + value
                L       A, #0            ; DD = 1, as at the call site
                RT

                org 06980h
mb_lo:          DB      0cfh, 0ceh, 0d2h, 0d3h, 0d4h, 0d5h, 0d6h, 090h, 088h, 075h
                DB      089h, 077h, 086h, 08dh, 08eh, 051h, 0d1h, 0d0h, 042h
                org 069c0h
mb_hi:          DB      003h, 003h, 003h, 003h, 003h, 003h, 003h, 003h, 003h, 000h
                DB      003h, 000h, 003h, 003h, 003h, 001h, 003h, 003h, 002h
