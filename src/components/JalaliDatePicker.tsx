import { useState, useRef, useEffect } from 'react';
import * as jalaali from 'jalaali-js';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { PERSIAN_MONTHS, getTodayJalaliClient } from '../lib/api';

interface JalaliDatePickerProps {
  label?: string;
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
}

const WEEKDAYS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];

function parseJalali(val: string): { jy: number; jm: number; jd: number } {
  const parts = (val || getTodayJalaliClient()).split('/').map(Number);
  if (parts.length === 3 && jalaali.isValidJalaaliDate(parts[0], parts[1], parts[2])) {
    return { jy: parts[0], jm: parts[1], jd: parts[2] };
  }
  const today = getTodayJalaliClient().split('/').map(Number);
  return { jy: today[0], jm: today[1], jd: today[2] };
}

export default function JalaliDatePicker({
  label,
  value,
  onChange,
  placeholder = '1404/01/01',
}: JalaliDatePickerProps) {
  const [open, setOpen] = useState(false);
  const parsed = parseJalali(value);
  const [viewYear, setViewYear] = useState(parsed.jy);
  const [viewMonth, setViewMonth] = useState(parsed.jm);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const p = parseJalali(value);
    setViewYear(p.jy);
    setViewMonth(p.jm);
  }, [value]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const daysInMonth = jalaali.jalaaliMonthLength(viewYear, viewMonth);
  const firstGregorian = jalaali.toGregorian(viewYear, viewMonth, 1);
  const firstDateObj = new Date(firstGregorian.gy, firstGregorian.gm - 1, firstGregorian.gd);
  // JS getDay(): 0=Sun..6=Sat -> Persian week starts on Sat (0)
  const startOffset = (firstDateObj.getDay() + 1) % 7;

  const prevMonth = () => {
    if (viewMonth === 1) {
      setViewMonth(12);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 12) {
      setViewMonth(1);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const selectDay = (day: number) => {
    const formatted = `${viewYear}/${String(viewMonth).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
    onChange(formatted);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative">
      {label && <label className="block text-xs font-medium text-slate-600 mb-1">{label}</label>}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full min-w-[140px] flex items-center justify-between gap-2 px-3 py-2 text-sm bg-white border border-slate-300 rounded-md hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15 transition-colors text-slate-800"
      >
        <span className="font-mono-num tabular-nums">{value || placeholder}</span>
        <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
      </button>

      {open && (
        <div className="absolute right-0 mt-1.5 w-64 bg-white border border-slate-200 rounded-lg shadow-lg p-3 z-40">
          <div className="flex items-center justify-between mb-3">
            <button
              type="button"
              onClick={prevMonth}
              className="p-1.5 rounded hover:bg-slate-100 text-slate-600"
              aria-label="ماه قبل"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <div className="text-sm font-semibold text-slate-900 tabular-nums">
              {PERSIAN_MONTHS[viewMonth - 1]} {viewYear}
            </div>
            <button
              type="button"
              onClick={nextMonth}
              className="p-1.5 rounded hover:bg-slate-100 text-slate-600"
              aria-label="ماه بعد"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1 mb-1">
            {WEEKDAYS.map((w) => (
              <div key={w} className="text-center text-[11px] font-medium text-slate-400 py-1">
                {w}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: startOffset }).map((_, i) => (
              <div key={`empty-${i}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
              const isSelected =
                parsed.jy === viewYear && parsed.jm === viewMonth && parsed.jd === day;
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => selectDay(day)}
                  className={`h-8 text-xs rounded-md tabular-nums transition-colors ${
                    isSelected
                      ? 'bg-[#0F2942] text-white font-semibold'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {day}
                </button>
              );
            })}
          </div>

          <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                onChange(getTodayJalaliClient());
                setOpen(false);
              }}
              className="text-xs font-medium text-[#0F2942] hover:underline"
            >
              انتخاب امروز
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              بستن
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
