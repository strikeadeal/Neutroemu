//! Real-time clock backend: the host's local time plus an offset the game (or player) can set.

use dust_core::rtc::{self, Date, Time};
use std::{any::Any, cell::Cell, rc::Rc};

#[derive(Default)]
pub struct Clock {
    host: Cell<i64>,
    offset: Cell<i64>,
}

impl Clock {
    pub fn set_host(&self, local_secs: i64) {
        self.host.set(local_secs);
    }
    pub fn offset(&self) -> i64 {
        self.offset.get()
    }
    pub fn set_offset(&self, secs: i64) {
        self.offset.set(secs);
    }
    fn now(&self) -> i64 {
        self.host.get() + self.offset.get()
    }
}

pub struct Backend(pub Rc<Clock>);

/// Days since 1970-01-01 -> (year, month, day). Howard Hinnant's `civil_from_days`.
pub fn civil_from_days(z: i64) -> (i64, u8, u8) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u8;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u8;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Inverse of `civil_from_days`.
pub fn days_from_civil(y: i64, m: u8, d: u8) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(m);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn to_ds(secs: i64) -> (Date, Time) {
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let (y, month, day) = civil_from_days(days);
    let date = Date {
        // The DS clock covers 2000-2099.
        years_since_2000: (y - 2000).clamp(0, 99) as u8,
        month,
        day,
        days_from_sunday: (days + 4).rem_euclid(7) as u8, // 1970-01-01 was a Thursday
    };
    let time = Time { hour: (tod / 3600) as u8, minute: (tod / 60 % 60) as u8, second: (tod % 60) as u8 };
    (date, time)
}

impl rtc::Backend for Backend {
    fn as_any(&self) -> &dyn Any {
        self
    }
    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
    fn get_time(&mut self) -> Time {
        to_ds(self.0.now()).1
    }
    fn get_date_time(&mut self) -> (Date, Time) {
        to_ds(self.0.now())
    }
    fn set_date_time(&mut self, (date, time): (Date, Time)) {
        if !(1..=12).contains(&date.month) || !(1..=31).contains(&date.day) {
            return;
        }
        let days = days_from_civil(2000 + i64::from(date.years_since_2000), date.month, date.day);
        let secs = days * 86_400 + i64::from(time.hour) * 3600 + i64::from(time.minute) * 60 + i64::from(time.second);
        self.0.set_offset(secs - self.0.host.get());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_dates() {
        // 2026-12-06 09:30:15 local, a Sunday.
        let secs = days_from_civil(2026, 12, 6) * 86_400 + 9 * 3600 + 30 * 60 + 15;
        let (d, t) = to_ds(secs);
        assert_eq!((d.years_since_2000, d.month, d.day, d.days_from_sunday), (26, 12, 6, 0));
        assert_eq!((t.hour, t.minute, t.second), (9, 30, 15));
        // Leap day.
        let (d, _) = to_ds(days_from_civil(2024, 2, 29) * 86_400);
        assert_eq!((d.month, d.day, d.days_from_sunday), (2, 29, 4));
    }

    #[test]
    fn round_trip_every_day_2000_2099() {
        for days in days_from_civil(2000, 1, 1)..days_from_civil(2100, 1, 1) {
            let (y, m, d) = civil_from_days(days);
            assert_eq!(days_from_civil(y, m, d), days);
        }
    }

    #[test]
    fn game_setting_clock_sets_offset() {
        let clock = Rc::new(Clock::default());
        clock.set_host(days_from_civil(2026, 1, 1) * 86_400);
        let mut b = Backend(clock.clone());
        let (date, time) = to_ds(days_from_civil(2030, 6, 15) * 86_400 + 3600);
        rtc::Backend::set_date_time(&mut b, (date, time));
        let (d2, t2) = rtc::Backend::get_date_time(&mut b);
        assert_eq!((d2.years_since_2000, d2.month, d2.day, t2.hour), (30, 6, 15, 1));
        // Offset persists as host time advances.
        clock.set_host(clock.host.get() + 60);
        assert_eq!(rtc::Backend::get_time(&mut b).minute, 1);
    }
}
