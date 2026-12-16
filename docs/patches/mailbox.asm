; P13 (OKI M66911): "mailbox" datalog through the ROM emulator trace (P13Live, Moates Ostrich 2.0)
; Assemble with asm662 -m 66911 (oki66k-tools); the code goes to 0x5900-0x59FF, the read windows
; are 0x5A00-0x5A1F and 0x5B00-0x5BFF (FF in all known P13/P14/P39 ROMs: free 0x5837-0x5FFF).
;
; Hook site (stock -> patched):
;   0x0C7E  00 00 00  NOP NOP NOP  ->  32 00 59  CAL mbox   (start of the background loop main_loop;
;   the other three NOPs at 0x0C81-0x0C83 stay)
;
; Every pass of the background loop sends one RAM byte: the ECU reads two ROM addresses,
;   0x5A00 + i      (i = item number, 0..MB_N-1)
;   0x5B00 + value  (value = the RAM byte of item i)
; The emulator sees both reads in its address trace. Nothing else reads 0x5A00-0x5BFF, so the pairs
; can be traced with a window; a pair with a lost half is dropped by the host.
;
; RAM: 0x1C9 item number, 0x1CA-0x1CB scratch word. Not referenced by the stock code of the
; JDM, USDM and Ab0VE listings (gap 0x1BE-0x1D7) and not written in long ROM runs of the
; editor interpreter (tests/mailbox.cjs). Cleared or not at power-on does not matter: i wraps.
;
; Registers: changes A, DP, X1 and the flags; returns with DD = 1 as at the call site
; (main_loop sets everything it uses afresh). LRB and USP are not touched.
;
; Item list (RAM address -> parameter of the diagnostic table 0x20, as OBD1MON params.csv):
;   0 3C1 PID00 period hi    1 3C0 PID01 period lo    2 3C4 PID08    3 3C5 PID09    4 3C6 PID0B
;   5 3C7 PID0C   6 3C8 PID0D   7 3DA PID10 ECT   8 3D2 PID11 IAT   9 075 PID12 MAP  10 3D3 PID13 BARO
;  11 077 PID14 TPS  12 3D0 PID15 O2  13 3D7 PID17 battery  14 3D8 PID19 ELD  15 161 PID20 O2 trim
;  16 3C3 PID24 injection hi  17 3C2 PID25 injection lo  18 282 PID26 ignition advance

MB_I            EQU     001c9h          ; item number
MB_W            EQU     001cah          ; scratch word (even address)
MB_N            EQU     19              ; items
MB_IDXW         EQU     05a00h          ; window of item numbers
MB_VALW         EQU     05b00h          ; window of values

                org 0c7eh
                CAL     mbox            ; replaces NOP NOP NOP

                org 05900h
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
                LCB     A, MB_IDXW[X1]   ; read 1: 0x5A00 + i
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
                LCB     A, MB_VALW[X1]   ; read 2: 0x5B00 + value
                L       A, #0            ; DD = 1, as at the call site
                RT

                org 05980h
mb_lo:          DB      0c1h, 0c0h, 0c4h, 0c5h, 0c6h, 0c7h, 0c8h, 0dah, 0d2h, 075h
                DB      0d3h, 077h, 0d0h, 0d7h, 0d8h, 061h, 0c3h, 0c2h, 082h
                org 059c0h
mb_hi:          DB      003h, 003h, 003h, 003h, 003h, 003h, 003h, 003h, 003h, 000h
                DB      003h, 000h, 003h, 003h, 003h, 001h, 003h, 003h, 002h
