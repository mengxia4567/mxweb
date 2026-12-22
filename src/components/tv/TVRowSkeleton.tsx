export default function TVRowSkeleton({
  title,
  subtitle,
  count = 6,
}: {
  title?: string;
  subtitle?: string;
  count?: number;
}) {
  return (
    <section
      className='mt-8 first:mt-0'
      aria-busy='true'
      aria-label={title ? `${title}正在加载` : '内容正在加载'}
    >
      <div className='mb-2 flex items-end justify-between gap-4'>
        <div className='min-w-0'>
          {title ? (
            <h2 className='text-2xl font-medium leading-8 text-[#ededed] lg:text-3xl lg:leading-10'>
              {title}
            </h2>
          ) : (
            <div className='h-8 w-32 animate-pulse rounded-lg bg-[#232325] motion-reduce:animate-none lg:h-10 lg:w-40' />
          )}
          {subtitle ? (
            <p className='mt-1 text-lg text-[#a1a1a6]'>{subtitle}</p>
          ) : (
            <div className='mt-2 h-5 w-44 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none' />
          )}
        </div>
      </div>
      <div aria-hidden='true' className='-mx-2 flex gap-4 overflow-hidden p-2'>
        {Array.from({ length: count }).map((_, index) => (
          <div
            key={index}
            className='w-44 shrink-0 rounded-2xl p-2 lg:w-52 2xl:w-56'
          >
            <div className='aspect-[2/3] animate-pulse rounded-lg bg-[#222224] motion-reduce:animate-none' />
            <div className='mt-3 h-6 w-4/5 animate-pulse rounded bg-[#222224] motion-reduce:animate-none' />
            <div className='mt-2 h-5 w-2/3 animate-pulse rounded bg-[#1b1b1d] motion-reduce:animate-none' />
          </div>
        ))}
      </div>
    </section>
  );
}
