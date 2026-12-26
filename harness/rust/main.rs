// The program REWA starts for a Rust library: it keeps the real standard output
// for answers, sends whatever the library prints to a file, and hands both to
// `port::__rewa::main` (see kit.rs).

use std::fs::{File, OpenOptions};

#[cfg(windows)]
fn redirect(to: &File) -> File {
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    extern "system" {
        fn GetStdHandle(which: u32) -> *mut c_void;
        fn SetStdHandle(which: u32, handle: *mut c_void) -> i32;
    }
    const STDOUT: u32 = -11i32 as u32;
    unsafe {
        let real = GetStdHandle(STDOUT);
        SetStdHandle(STDOUT, to.as_raw_handle() as *mut c_void);
        File::from_raw_handle(real as _)
    }
}

#[cfg(unix)]
fn redirect(to: &File) -> File {
    use std::os::unix::io::{AsRawFd, FromRawFd};
    extern "C" {
        fn dup(fd: i32) -> i32;
        fn dup2(from: i32, to: i32) -> i32;
    }
    unsafe {
        let real = dup(1);
        dup2(to.as_raw_fd(), 1);
        File::from_raw_fd(real)
    }
}

fn main() {
    let path = std::env::current_exe().unwrap().with_file_name(format!("printed-{}", std::process::id()));
    let printed = OpenOptions::new().create(true).truncate(true).write(true).open(&path).unwrap();
    let reader = File::open(&path).unwrap();
    let real = redirect(&printed);
    // Node gives a deeply nested call about as much room as this.
    let code = std::thread::Builder::new().stack_size(256 << 20).spawn(move || port::__rewa::main(real, reader)).unwrap().join().unwrap_or(2);
    drop(printed);
    let _ = std::fs::remove_file(&path);
    std::process::exit(code);
}
