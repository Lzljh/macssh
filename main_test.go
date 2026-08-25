package main

import (
	"math"
	"testing"
)

const linuxSample = `cpu  100 0 100 700 0 500 0 0 0 0
cpu  150 0 150 750 0 600 0 0 0 0
--MEM--
MemTotal:       16000000 kB
MemAvailable:    6000000 kB
--LOAD--
1.50 0.80 0.30 2/123 4567
--DF--
/dev/disk1s1  245107276 98042910 147064366   40%    /`

func TestParseLinuxStats(t *testing.T) {
	st, err := parseLinuxStats(linuxSample)
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	cpu := st["cpu"].(float64)
	want := 100.0 * (1650 - 1400 - (750 - 700)) / (1650 - 1400)
	if math.Abs(cpu-want) > 0.01 {
		t.Fatalf("cpu=%v want %v", cpu, want)
	}
	if st["memTotal"].(uint64) != 16000000*1024 {
		t.Fatalf("memTotal wrong: %v", st["memTotal"])
	}
	if st["memUsed"].(uint64) != 10000000*1024 {
		t.Fatalf("memUsed wrong: %v", st["memUsed"])
	}
	load := st["load"].([]float64)
	if load[0] != 1.5 || load[1] != 0.8 || load[2] != 0.3 {
		t.Fatalf("load wrong: %v", load)
	}
	if st["diskTotal"].(uint64) != 245107276*1024 {
		t.Fatalf("diskTotal wrong")
	}
}

const darwinSample = `CPU usage: 5.10% user, 8.20% sys, 86.69% idle
17179869184
vm_stat page size of 4096 bytes is not standard; using 4096
Pages free: 123456.
Pages inactive: 23456.
Filesystem   1024-blocks     Used Available Capacity iused ifree %iused  Mounted on
/dev/disk3s1s1 245107276 98042910        0    100% 789654 22147483647    0%   /
load averages: 1.20 2.34 3.56 ending`

func TestParseDarwinStats(t *testing.T) {
	st, err := parseDarwinStats(darwinSample)
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if st["cpu"].(float64) != 13.3 {
		t.Fatalf("cpu=%v", st["cpu"])
	}
	if st["memTotal"].(uint64) != 17179869184 {
		t.Fatalf("memTotal=%v", st["memTotal"])
	}
	wantAvail := uint64(123456+23456) * 4096
	if st["memUsed"].(uint64) != uint64(17179869184)-wantAvail {
		t.Fatalf("memUsed=%v", st["memUsed"])
	}
	load := st["load"].([]float64)
	if load[2] != 3.56 {
		t.Fatalf("load=%v", load)
	}
}
