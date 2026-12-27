// The maps and sets of the crate `indexmap`, for programs that depend on it.
impl<K: Read + Eq + Hash, V: Read, S: BuildHasher + Default> Read for ::indexmap::IndexMap<K, V, S> { fn read(v: &J) -> Result<Self, String> { pairs(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::default()) } }
impl<T: Read + Eq + Hash, S: BuildHasher + Default> Read for ::indexmap::IndexSet<T, S> { fn read(v: &J) -> Result<Self, String> { Vec::<T>::read(v).map(|x| x.into_iter().collect()) } fn absent() -> Option<Self> { Some(Self::default()) } }
impl<K: Write, V: Write, S> Write for ::indexmap::IndexMap<K, V, S> { fn write(&self, o: &mut String) { entries(self.iter(), o) } }
impl<T: Write, S> Write for ::indexmap::IndexSet<T, S> { fn write(&self, o: &mut String) { many("set", self.iter(), o) } }
