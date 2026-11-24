package server

import (
	"fmt"
	"testing"
)

func calRun(t *testing.T, g *rig) {
	t.Helper()
	for _, step := range []string{"open", "short", "load", "done"} {
		if c := call(t, g.ts, "POST", "/api/cal/step/"+step, `{"fresh":`+fmt.Sprint(step == "open")+`}`, nil); c != 200 {
			t.Fatalf("cal %s: %d", step, c)
		}
	}
}

// A calibration started from TUNE is for the profile under it (401 points over
// the profile range), never TUNE's narrow 101 point window.
func TestCalibrationEndsTune(t *testing.T) {
	g := newRig(t, "869", true, false)
	call(t, g.ts, "POST", "/api/profile", `{"id":"869"}`, nil)
	call(t, g.ts, "POST", "/api/sweep", "", nil)
	var st State
	call(t, g.ts, "POST", "/api/tune", `{"on":true}`, &st)
	if !st.Tune.Active || st.Config.Points != tunePoints {
		t.Fatalf("tune on: %+v", st.Config)
	}
	calRun(t, g)
	var cal CalState
	if c := call(t, g.ts, "POST", "/api/cal/save", "{}", &cal); c != 200 || cal.Active == nil || *cal.Active.Slot != 5 {
		t.Fatalf("save: %d %+v", c, cal.Active)
	}
	if a := cal.Active; a.Start != 779e6 || a.Stop != 959e6 || a.Points != 401 {
		t.Errorf("calibrated %+v, want the 869 profile", a)
	}
	call(t, g.ts, "GET", "/api/state", "", &st)
	if st.Tune.Active || st.Config.Points != 401 || st.Config.Profile != "869" {
		t.Errorf("after cal: tune %v cfg %+v", st.Tune.Active, st.Config)
	}
}

// A profile's slot only takes that profile's own sweep; a custom range goes
// to CUSTOM by default.
func TestSaveSlotMatchesRange(t *testing.T) {
	g := newRig(t, "869", true, false)
	call(t, g.ts, "POST", "/api/profile", `{"id":"869"}`, nil)
	call(t, g.ts, "POST", "/api/config", `{"start":800000000,"stop":900000000,"points":201}`, nil)
	calRun(t, g)
	if c := call(t, g.ts, "POST", "/api/cal/save", `{"slot":5}`, nil); c != 409 {
		t.Errorf("custom range into the 869 slot: %d, want 409", c)
	}
	var cal CalState
	if c := call(t, g.ts, "POST", "/api/cal/save", "{}", &cal); c != 200 || *cal.Active.Slot != CustomSlot {
		t.Fatalf("default save: %d %+v", c, cal.Active)
	}
	// Back on the 869 range with its points: its own slot is fine.
	call(t, g.ts, "POST", "/api/config", `{"start":779000000,"stop":959000000,"points":401}`, nil)
	calRun(t, g)
	if c := call(t, g.ts, "POST", "/api/cal/save", "{}", &cal); c != 200 || *cal.Active.Slot != 5 {
		t.Errorf("869 range saved to %d (%d), want 5", *cal.Active.Slot, c)
	}
}
