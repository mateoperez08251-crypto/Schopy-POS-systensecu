import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DateRange, fromDayKey, getCalendarDays, toDayKey } from '../../utils/dateRanges';

const WEEK_DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

interface PeriodCalendarProps {
  year: number;
  month: number;
  range: DateRange;
  daysWithSales: Record<string, number>;
  onDayClick: (day: string) => void;
  onMonthChange: (delta: number) => void;
  onToday: () => void;
}

const PeriodCalendar: React.FC<PeriodCalendarProps> = ({
  year,
  month,
  range,
  daysWithSales,
  onDayClick,
  onMonthChange,
  onToday,
}) => {
  const today = toDayKey(new Date());
  const monthLabel = new Date(year, month, 1).toLocaleDateString('es-DO', { month: 'long', year: 'numeric' });
  const navButton: React.CSSProperties = {
    padding: '5px',
    border: '1px solid var(--border-medium)',
    background: 'var(--bg-card)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: '6px',
  };

  return (
    <div style={{ padding: '14px 16px' }}>
      <div className="flex-between" style={{ marginBottom: '12px' }}>
        <button type="button" onClick={() => onMonthChange(-1)} style={navButton} aria-label="Mes anterior">
          <ChevronLeft size={16} />
        </button>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontWeight: 700, fontSize: '0.88rem', textTransform: 'capitalize', color: 'var(--text-primary)' }}>
            {monthLabel}
          </div>
          <button
            type="button"
            onClick={onToday}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--accent-primary)',
              fontSize: '0.72rem',
              fontWeight: 700,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            Ir a hoy
          </button>
        </div>
        <button type="button" onClick={() => onMonthChange(1)} style={navButton} aria-label="Mes siguiente">
          <ChevronRight size={16} />
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px' }}>
        {WEEK_DAYS.map((day) => (
          <div
            key={day}
            style={{
              textAlign: 'center',
              fontSize: '0.68rem',
              fontWeight: 700,
              color: 'var(--text-muted)',
              paddingBottom: '5px',
              textTransform: 'uppercase',
            }}
          >
            {day}
          </div>
        ))}

        {getCalendarDays(year, month).map((day) => {
          const date = fromDayKey(day);
          const inRange = day >= range.from && day <= range.to;
          const isEdge = day === range.from || day === range.to;
          const isOtherMonth = date.getMonth() !== month;
          const hasSales = (daysWithSales[day] || 0) > 0;

          let color = isOtherMonth ? 'var(--text-muted)' : 'var(--text-primary)';
          if (inRange) color = 'var(--accent-primary)';
          if (isEdge) color = '#FFFFFF';

          return (
            <button
              key={day}
              type="button"
              onClick={() => onDayClick(day)}
              aria-pressed={inRange}
              aria-label={date.toLocaleDateString('es-DO', { dateStyle: 'full' })}
              title={hasSales ? `${daysWithSales[day]} servicio(s)` : undefined}
              style={{
                position: 'relative',
                aspectRatio: '1',
                border: day === today ? '1px solid var(--accent-primary)' : '1px solid transparent',
                borderRadius: '6px',
                background: isEdge ? 'var(--accent-primary)' : inRange ? 'var(--accent-primary-light)' : 'transparent',
                color,
                fontSize: '0.8rem',
                fontWeight: inRange ? 700 : 500,
                fontVariantNumeric: 'tabular-nums',
                opacity: isOtherMonth && !inRange ? 0.45 : 1,
                cursor: 'pointer',
                transition: 'background-color 120ms ease',
              }}
            >
              {date.getDate()}
              {hasSales && (
                <span
                  style={{
                    position: 'absolute',
                    bottom: '3px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    width: '4px',
                    height: '4px',
                    borderRadius: '50%',
                    background: isEdge ? '#FFFFFF' : 'var(--accent-success)',
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '10px', fontSize: '0.73rem', color: 'var(--text-muted)' }}>
        <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--accent-success)' }} />
        Días con servicios registrados
      </div>
    </div>
  );
};

export default PeriodCalendar;
