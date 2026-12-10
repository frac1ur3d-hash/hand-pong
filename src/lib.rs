//! Zero-allocation Rust/WASM physics & One-Euro Filter engine for Hand Pong.
//! Communicates with JS via a flat f32 state buffer in linear WASM memory.

use core::cell::UnsafeCell;
use core::f32::consts::PI;

struct SyncCell<T>(UnsafeCell<T>);
unsafe impl<T> Sync for SyncCell<T> {}

impl<T> SyncCell<T> {
    const fn new(val: T) -> Self {
        Self(UnsafeCell::new(val))
    }

    #[inline]
    #[allow(clippy::mut_from_ref)]
    unsafe fn get_mut(&self) -> &mut T {
        &mut *self.0.get()
    }

    #[inline]
    fn as_ptr(&self) -> *const T {
        self.0.get() as *const T
    }
}

/// Shared state layout read directly by JS from WebAssembly.Memory:
/// [0] ball_x, [1] ball_y, [2] ball_z
/// [3] paddle_x, [4] paddle_y
/// [5] ai_x, [6] ai_y
/// [7] player_score, [8] ai_score
/// [9] hit_flash
/// [10] paddle_radius, [11] ai_radius, [12] ball_radius
const STATE_LEN: usize = 13;
static STATE: SyncCell<[f32; STATE_LEN]> = SyncCell::new([
    0.0, 0.0, 0.5, // ball
    0.0, 0.0, // player paddle
    0.0, 0.0, // ai paddle
    0.0, 0.0, // scores
    0.0, // hit_flash
    0.28, 0.20, 0.065, // radii: generous player paddle, smaller AI paddle
]);

#[derive(Clone, Copy)]
struct OneEuroFilter {
    min_cutoff: f32,
    beta: f32,
    d_cutoff: f32,
    x_prev: f32,
    dx_prev: f32,
    initialized: bool,
}

impl OneEuroFilter {
    const fn new(min_cutoff: f32, beta: f32, d_cutoff: f32) -> Self {
        Self {
            min_cutoff,
            beta,
            d_cutoff,
            x_prev: 0.0,
            dx_prev: 0.0,
            initialized: false,
        }
    }

    #[inline]
    fn alpha(cutoff: f32, dt: f32) -> f32 {
        let tau = 1.0 / (2.0 * PI * cutoff);
        1.0 / (1.0 + tau / dt.max(0.0005))
    }

    fn filter(&mut self, x: f32, dt: f32) -> f32 {
        if !self.initialized {
            self.initialized = true;
            self.x_prev = x;
            self.dx_prev = 0.0;
            return x;
        }
        let dt_safe = dt.max(0.0005);
        let dx = (x - self.x_prev) / dt_safe;
        let a_d = Self::alpha(self.d_cutoff, dt_safe);
        let dx_hat = a_d * dx + (1.0 - a_d) * self.dx_prev;

        let cutoff = self.min_cutoff + self.beta * dx_hat.abs();
        let a = Self::alpha(cutoff, dt_safe);
        let x_hat = a * x + (1.0 - a) * self.x_prev;

        self.x_prev = x_hat;
        self.dx_prev = dx_hat;
        x_hat
    }
}

struct Engine {
    ball_vx: f32,
    ball_vy: f32,
    ball_vz: f32,
    target_x: f32,
    target_y: f32,
    vel_x: f32,
    vel_y: f32,
    time_since_input: f32,
    serve_pause: f32,
    filter_x: OneEuroFilter,
    filter_y: OneEuroFilter,
    rng_state: u32,
}

static ENGINE: SyncCell<Engine> = SyncCell::new(Engine {
    ball_vx: 0.35,
    ball_vy: 0.22,
    ball_vz: 0.68,
    target_x: 0.0,
    target_y: 0.0,
    vel_x: 0.0,
    vel_y: 0.0,
    time_since_input: 0.0,
    serve_pause: 0.6,
    // Tuned for low-latency hand tracking: 1.8 Hz min cutoff, 0.04 speed coefficient
    filter_x: OneEuroFilter::new(1.8, 0.04, 1.0),
    filter_y: OneEuroFilter::new(1.8, 0.04, 1.0),
    rng_state: 0x1234_5678,
});

fn rand_unit(rng: &mut u32) -> f32 {
    let mut x = *rng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *rng = x;
    ((x & 0xFFFF) as f32 / 65535.0) - 0.5
}

unsafe fn reset_ball(state: &mut [f32; STATE_LEN], eng: &mut Engine, toward_player: bool) {
    state[0] = rand_unit(&mut eng.rng_state) * 0.35;
    state[1] = rand_unit(&mut eng.rng_state) * 0.25;
    state[2] = 0.5;
    eng.ball_vx = rand_unit(&mut eng.rng_state) * 0.5;
    eng.ball_vy = rand_unit(&mut eng.rng_state) * 0.45;
    eng.ball_vz = if toward_player { 0.68 } else { -0.68 };
    eng.serve_pause = 0.6;
}

#[no_mangle]
pub extern "C" fn get_state_ptr() -> *const f32 {
    STATE.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn get_state_len() -> usize {
    STATE_LEN
}

#[no_mangle]
pub extern "C" fn reset_game(seed: u32) {
    unsafe {
        let state = STATE.get_mut();
        let eng = ENGINE.get_mut();
        eng.rng_state = if seed == 0 { 0xCAFE_BABE } else { seed };
        state[7] = 0.0;
        state[8] = 0.0;
        state[9] = 0.0;
        reset_ball(state, eng, true);
    }
}

/// Called whenever a new camera frame (or pointer move) produces a hand position in [-1, 1].
#[no_mangle]
pub extern "C" fn push_hand_sample(raw_x: f32, raw_y: f32, dt_sec: f32) {
    unsafe {
        let eng = ENGINE.get_mut();
        let clamped_x = raw_x.clamp(-0.92, 0.92);
        let clamped_y = raw_y.clamp(-0.85, 0.85);
        let fx = eng.filter_x.filter(clamped_x, dt_sec);
        let fy = eng.filter_y.filter(clamped_y, dt_sec);

        let dt_safe = dt_sec.max(0.004);
        eng.vel_x = ((fx - eng.target_x) / dt_safe).clamp(-4.0, 4.0);
        eng.vel_y = ((fy - eng.target_y) / dt_safe).clamp(-4.0, 4.0);
        eng.target_x = fx;
        eng.target_y = fy;
        eng.time_since_input = 0.0;
    }
}

/// Called every display frame (60-120 Hz) to extrapolate paddle and advance 3D ball physics.
#[no_mangle]
pub extern "C" fn step(dt_sec: f32) {
    let dt = dt_sec.clamp(0.001, 0.05);
    unsafe {
        let state = STATE.get_mut();
        let eng = ENGINE.get_mut();

        // Extrapolate paddle up to 45ms ahead between 30fps camera frames
        eng.time_since_input = (eng.time_since_input + dt).min(0.045);
        let pred_x = (eng.target_x + eng.vel_x * eng.time_since_input * 0.5).clamp(-0.92, 0.92);
        let pred_y = (eng.target_y + eng.vel_y * eng.time_since_input * 0.5).clamp(-0.85, 0.85);
        state[3] = pred_x;
        state[4] = pred_y;

        // Brief serve pause after each point so the player can get ready
        if eng.serve_pause > 0.0 {
            eng.serve_pause = (eng.serve_pause - dt).max(0.0);
        } else {
            // Advance ball
            state[0] += eng.ball_vx * dt;
            state[1] += eng.ball_vy * dt;
            state[2] += eng.ball_vz * dt;
        }

        // Wall bounces
        if state[0] > 0.95 || state[0] < -0.95 {
            eng.ball_vx = -eng.ball_vx;
            state[0] = state[0].clamp(-0.95, 0.95);
        }
        if state[1] > 0.85 || state[1] < -0.85 {
            eng.ball_vy = -eng.ball_vy;
            state[1] = state[1].clamp(-0.85, 0.85);
        }

        // Human-like AI tracking with capped max speed so angled shots can beat it
        let max_ai_step = 0.95 * dt;
        let ai_dx = (state[0] - state[5]).clamp(-max_ai_step, max_ai_step);
        let ai_dy = (state[1] - state[6]).clamp(-max_ai_step, max_ai_step);
        state[5] += ai_dx;
        state[6] += ai_dy;

        let ball_r = state[12];

        // Far plane (AI)
        if state[2] <= 0.05 && eng.ball_vz < 0.0 {
            let dx = state[0] - state[5];
            let dy = state[1] - state[6];
            let dist = (dx * dx + dy * dy).sqrt();
            if dist < state[11] + ball_r {
                eng.ball_vz = (eng.ball_vz.abs() * 1.03).min(1.9);
                eng.ball_vx = (eng.ball_vx + dx * 2.2).clamp(-1.8, 1.8);
                eng.ball_vy = (eng.ball_vy + dy * 2.2).clamp(-1.8, 1.8);
            } else {
                state[7] += 1.0;
                reset_ball(state, eng, true);
            }
        }

        // Near plane (Player)
        if state[2] >= 0.94 && eng.ball_vz > 0.0 {
            let dx = state[0] - state[3];
            let dy = state[1] - state[4];
            let dist = (dx * dx + dy * dy).sqrt();
            if dist < state[10] + ball_r {
                eng.ball_vz = -(eng.ball_vz.abs() * 1.05).min(2.0);
                eng.ball_vx = (eng.ball_vx + dx * 2.5 + eng.vel_x * 0.25).clamp(-1.9, 1.9);
                eng.ball_vy = (eng.ball_vy + dy * 2.5 + eng.vel_y * 0.25).clamp(-1.9, 1.9);
                state[9] = 1.0;
            } else if state[2] >= 1.04 {
                state[8] += 1.0;
                reset_ball(state, eng, false);
            }
        }

        if state[9] > 0.0 {
            state[9] = (state[9] - dt * 4.5).max(0.0);
        }
    }
}
